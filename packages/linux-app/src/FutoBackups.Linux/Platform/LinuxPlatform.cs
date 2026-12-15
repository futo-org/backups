using System.Reflection;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform.DBus;
using FutoBackups.Linux.Platform.Helper;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform;

public sealed class LinuxPlatform : IPlatform, IDisposable
{
    public const string FailureNotificationId = "backup-failed";
    public const uint OwnerReturnMs = 3000;

    private static readonly TimeSpan UsbPollInterval = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan StartupProbeLimit = TimeSpan.FromSeconds(3);

    private readonly SynchronizationContext main;
    private readonly Adw.Application application;
    private readonly WindowHost host;
    private readonly Func<string> keepAwakeReason;
    private readonly AutostartEntry autostart;
    private readonly string appState;
    private readonly MachineProbe probe;
    private readonly SleepInhibitor inhibitor;
    private readonly SnapshotHelper helper;
    private readonly List<IDisposable> watches = [];
    private readonly UsbWatch usbWatch;
    private readonly Gio.ListModel? monitors;
    private readonly CoalescedRead<MachineSnapshot> refresher;
    private MachineSnapshot snapshot;
    private MachineState state;
    private long appliedRead;
    private bool reportsMachineChanges;
    private bool disposed;

    public LinuxPlatform(SynchronizationContext main, Adw.Application application, WindowHost host, Func<string> keepAwakeReason, XdgDirectories directories, DBusConnection system)
    {
        this.main = main;
        this.application = application;
        this.host = host;
        this.keepAwakeReason = keepAwakeReason;
        Home = directories.Home;
        appState = directories.AppState;
        autostart = new AutostartEntry(directories.Autostart, LinuxApp.Id, Environment.ProcessPath ?? "futo-backups");
        probe = new MachineProbe(new UPower(system), new NetworkManager(system));
        inhibitor = new SleepInhibitor(new Logind(system));
        helper = new SnapshotHelper(system);
        OwnerHelper = helper.ConfirmOwnerAsync;
        ComputerName = Bounded(() => new Hostname1(system).ComputerNameAsync(), Environment.MachineName);
        refresher = new CoalescedRead<MachineSnapshot>(ReadAsync, Publish);
        snapshot = ReadMachineAtStartup();
        monitors = Gdk.Display.GetDefault()?.GetMonitors();
        state = Compose();
        if (monitors is not null)
        {
            monitors.OnItemsChanged += MonitorsChanged;
        }

        usbWatch = new UsbWatch(TimeProvider.System, UsbPollInterval, PollUsb);
        _ = Guard.Task(WatchAsync(system));
    }

    public DesktopPlatform Desktop => DesktopPlatform.Linux;

    public IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths) => NativePath.Folders(paths, Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"));

    public IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders) => StateFolderExclusions.Paths(appState, folders);

    public string ComputerName { get; }

    public string Home { get; }

    public string AppVersion { get; } =
        Assembly.GetExecutingAssembly().GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "dev";

#if DEBUG
    public bool AllowsServerSelection => true;
#else
    public bool AllowsServerSelection => Environment.GetEnvironmentVariable("FUTO_BACKUPS_SERVER_SELECTION") == "1";
#endif

    public Func<Uri, Task<bool>> Open { get; set; } = _ => Task.FromResult(true);

    public Func<string, Task<bool>> OwnerHelper { get; set; }

    public Func<Task<bool>>? AskToRevealWithoutOwnerCheck { get; set; }

    public event Action? MachineChanged;

    public LinkLaunches Launches { get; } = new();

    public bool WatchesUsbDevices => usbWatch.IsWatching;

    public bool LaunchAtLogin
    {
        get => autostart.IsEnabled;
        set
        {
            if (value)
            {
                autostart.Enable(LinuxApp.BackgroundArgument);
            }
            else
            {
                autostart.Disable();
            }
        }
    }

    public void Post(Action action) => main.Post(_ => action(), null);

    public void StartReportingMachineChanges() => reportsMachineChanges = true;

    public Task<bool> OpenAsync(Uri url) => Launches.OpenAsync(url, Open);

    public IDisposable WatchUsbDevices() => usbWatch.Hold();

    public void ShowFailureNotification(FailureNotice notice)
    {
        var notification = Gio.Notification.New(notice.Title);
        notification.SetBody(notice.Body);
        notification.SetDefaultAction("app.open");
        notification.SetPriority(Gio.NotificationPriority.High);
        application.SendNotification(FailureNotificationId, notification);
    }

    public void WithdrawFailureNotifications() => application.WithdrawNotification(FailureNotificationId);

    public Task<OwnerCheck> ConfirmOwnerAsync(string message) =>
        OwnerConfirmation.CheckAsync(OwnerHelper, message, BackAtWindowAsync, AskOnMainAsync);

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

    public IDisposable KeepAwake()
    {
        var reason = keepAwakeReason();
        var sleep = inhibitor.Inhibit(Core.Strings.Text.CommonAppName, reason);
        var cookie = application.Inhibit(host.Window, Gtk.ApplicationInhibitFlags.Suspend, reason);
        return new Release(() =>
        {
            sleep.Dispose();
            if (cookie != 0)
            {
                application.Uninhibit(cookie);
            }
        });
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        usbWatch.Dispose();
        if (monitors is not null)
        {
            monitors.OnItemsChanged -= MonitorsChanged;
        }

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

    private Task<bool> BackAtWindowAsync()
    {
        var back = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() => host.WhenActiveWithin(OwnerReturnMs, back.SetResult));
        return back.Task;
    }

    private Task<bool> AskOnMainAsync()
    {
        var answered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task RelayAsync()
        {
            try
            {
                answered.TrySetResult(host.Visible is not null && AskToRevealWithoutOwnerCheck is { } ask && await ask());
            }
            catch (Exception error)
            {
                answered.TrySetException(error);
            }
        }

        Post(() => _ = RelayAsync());
        return answered.Task;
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

    private async Task WatchAsync(DBusConnection system)
    {
        var logind = new Logind(system);
        await Watch(() => logind.WatchWakeAsync(Woke)).ConfigureAwait(false);
        await Watch(() => new UPower(system).WatchAsync(Refresh)).ConfigureAwait(false);
        await Watch(() => new NetworkManager(system).WatchAsync(Refresh)).ConfigureAwait(false);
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
            _ = Guard.Task(reading);
        }
    }

    private void Publish(long read, MachineSnapshot? next, bool wake) => Post(() =>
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
            if (!UsbDevices.Scan().SequenceEqual(snapshot.UsbDevices))
            {
                Refresh();
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
        }
    }

    private void MonitorsChanged(Gio.ListModel sender, Gio.ListModel.ItemsChangedSignalArgs args) => Update(snapshot);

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

    private MachineState Compose() => MachineStates.From(snapshot, Connectors());

    private List<string?> Connectors()
    {
        var connectors = new List<string?>();
        if (monitors is null) return connectors;
        for (uint index = 0; index < monitors.GetNItems(); index++)
        {
            connectors.Add((monitors.GetObject(index) as Gdk.Monitor)?.GetConnector());
        }

        return connectors;
    }

    private sealed class Release(Action release) : IDisposable
    {
        public void Dispose() => release();
    }
}
