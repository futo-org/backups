using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform.DBus;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform;

public sealed class MachineHost : IDisposable
{
    private static readonly TimeSpan UsbPollInterval = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan StartupProbeLimit = TimeSpan.FromSeconds(3);

    private readonly Func<string> keepAwakeReason;
    private readonly Func<bool> hasExternalDisplay;
    private readonly Action<Action> post;
    private readonly Action<Task> observeTask;
    private readonly Func<IReadOnlyList<AttachedUsbDevice>> scanUsbDevices;
    private readonly MachineProbe probe;
    private readonly SleepInhibitor? inhibitor;
    private readonly Logind logind;
    private readonly List<IDisposable> watches = [];
    private readonly UsbWatch usbWatch;
    private readonly CoalescedRead<MachineSnapshot> refresher;
    private MachineSnapshot snapshot;
    private MachineState state;
    private long appliedRead;
    private bool reportsMachineChanges;
    private bool disposed;

    public MachineHost(DBusConnection system, DBusConnection? session, string appId, Func<string> keepAwakeReason,
        Func<bool> hasExternalDisplay, Action<Action> post, Action<Task> observeTask, TimeProvider clock,
        Func<IReadOnlyList<AttachedUsbDevice>>? scanUsbDevices = null, TimeSpan? callTimeout = null)
    {
        this.keepAwakeReason = keepAwakeReason;
        this.hasExternalDisplay = hasExternalDisplay;
        this.post = post;
        this.observeTask = observeTask;
        this.scanUsbDevices = scanUsbDevices ?? (() => UsbDevices.Scan());
        logind = new Logind(system);
        var power = new UPower(system, callTimeout);
        var network = new NetworkManager(system, callTimeout);
        probe = new MachineProbe(power, network, usbDevices: this.scanUsbDevices);
        inhibitor = session is null ? null : new SleepInhibitor(logind, new PowerManagement(session), new GnomeSession(session, appId));
        ComputerName = Bounded(() => new Hostname1(system).ComputerNameAsync(), Environment.MachineName);
        refresher = new CoalescedRead<MachineSnapshot>(ReadAsync, Publish);
        snapshot = ReadMachineAtStartup();
        state = Compose();
        usbWatch = new UsbWatch(clock, UsbPollInterval, PollUsb);
        observeTask(WatchAsync(logind, power, network));
    }

    public string ComputerName { get; }
    public bool WatchesUsbDevices => usbWatch.IsWatching;

    public event Action? MachineChanged;

    public void StartReportingMachineChanges() => reportsMachineChanges = true;

    public IDisposable WatchUsbDevices() => usbWatch.Hold();

    public void RefreshForSchedule() => Request(wake: true);

    public MachineState Machine()
    {
        if (!disposed)
        {
            snapshot = probe.Recheck(snapshot);
            state = Compose();
        }

        return state;
    }

    public void ExternalDisplayChanged() => Update(snapshot);

    public IDisposable KeepAwake() => inhibitor is null
        ? SleepInhibitor.InhibitSystem(logind, Text.CommonAppName, keepAwakeReason())
        : inhibitor.Inhibit(Text.CommonAppName, keepAwakeReason());

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        usbWatch.Dispose();

        lock (watches)
        {
            foreach (var watch in watches)
            {
                watch.Dispose();
            }

            watches.Clear();
        }
    }

    private static T Bounded<T>(Func<Task<T>> read, T fallback)
    {
        var task = Task.Run(read);
        try
        {
            return task.Wait(StartupProbeLimit) ? task.Result : fallback;
        }
        catch (AggregateException)
        {
            return fallback;
        }
    }

    private MachineSnapshot ReadMachineAtStartup()
    {
        try
        {
            return probe.ReadWithin(StartupProbeLimit);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return new MachineSnapshot(true, false, []);
        }
    }

    private async Task WatchAsync(Logind logind, UPower power, NetworkManager network)
    {
        await Watch(() => logind.WatchWakeAsync(Woke)).ConfigureAwait(false);
        await Watch(() => power.WatchAsync(Refresh)).ConfigureAwait(false);
        await Watch(() => network.WatchAsync(Refresh)).ConfigureAwait(false);
    }

    private async Task Watch(Func<ValueTask<IDisposable>> start)
    {
        try
        {
            var watch = await start().ConfigureAwait(false);
            lock (watches)
            {
                if (disposed)
                {
                    watch.Dispose();
                    return;
                }

                watches.Add(watch);
            }
        }
        catch (DBusExceptionBase)
        {
        }
    }

    private void Woke() => Request(wake: true);

    private void Refresh() => Request(wake: false);

    private void Request(bool wake)
    {
        if (disposed) return;
        if (refresher.Request(wake) is { } reading)
        {
            observeTask(reading);
        }
    }

    private void Publish(long read, MachineSnapshot? next, bool wake) => post(() =>
    {
        if (disposed) return;
        var changed = false;
        if (read > appliedRead)
        {
            appliedRead = read;
            changed = Update(next);
        }

        if (!changed && wake)
        {
            ReportMachineChanged();
        }
    });

    private async Task<MachineSnapshot?> ReadAsync()
    {
        try
        {
            return await probe.ReadAsync().ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or IOException or UnauthorizedAccessException or ObjectDisposedException)
        {
            return null;
        }
    }

    private void PollUsb()
    {
        try
        {
            if (!scanUsbDevices().SequenceEqual(snapshot.UsbDevices))
            {
                Refresh();
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
        }
    }

    private bool Update(MachineSnapshot? next)
    {
        if (disposed) return false;
        snapshot = next ?? snapshot;
        var composed = Compose();
        if (composed.Equals(state)) return false;
        state = composed;
        ReportMachineChanged();
        return true;
    }

    private void ReportMachineChanged()
    {
        if (reportsMachineChanges)
        {
            MachineChanged?.Invoke();
        }
    }

    private MachineState Compose() => MachineStates.From(snapshot, hasExternalDisplay());
}
