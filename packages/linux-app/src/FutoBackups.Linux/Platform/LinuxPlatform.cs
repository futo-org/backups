using System.Reflection;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Support;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform.Helper;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform;

public sealed class LinuxPlatform : IPlatform, IDisposable
{
    public const string FailureNotificationId = "backup-failed";
    public const uint OwnerReturnMs = 3000;

    private readonly SynchronizationContext main;
    private readonly Adw.Application application;
    private readonly WindowHost host;
    private readonly AutostartEntry autostart;
    private readonly string appState;
    private readonly MachineHost machine;
    private readonly Gio.ListModel? monitors;
    private bool disposed;

    public LinuxPlatform(SynchronizationContext main, Adw.Application application, WindowHost host, Func<string> keepAwakeReason, XdgDirectories directories, DBusConnection system, DBusConnection session)
    {
        this.main = main;
        this.application = application;
        this.host = host;
        Home = directories.Home;
        appState = directories.AppState;
        autostart = new AutostartEntry(directories.Autostart, LinuxApp.Id, Environment.ProcessPath ?? "futo-backups");
        var helper = new SnapshotHelper(system);
        Diagnostics = new LinuxDiagnosticReport(helper, Log.Recent);
        OwnerHelper = helper.ConfirmOwnerAsync;
        monitors = Gdk.Display.GetDefault()?.GetMonitors();
        machine = new MachineHost(system, session, LinuxApp.Id, keepAwakeReason, HasExternalDisplay, Post,
            task => _ = Guard.Task(task), TimeProvider.System);
        if (monitors is not null)
        {
            monitors.OnItemsChanged += MonitorsChanged;
        }
    }

    public IDiagnosticReport Diagnostics { get; internal set; }

    public DesktopPlatform Desktop => DesktopPlatform.Linux;

    public IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths) => NativePath.Folders(paths, Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"));

    public IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders) => StateFolderExclusions.Paths(appState, folders);

    public string ComputerName => machine.ComputerName;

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

    public event Action? MachineChanged
    {
        add => machine.MachineChanged += value;
        remove => machine.MachineChanged -= value;
    }

    public LinkLaunches Launches { get; } = new();

    public bool WatchesUsbDevices => machine.WatchesUsbDevices;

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

    public void StartReportingMachineChanges() => machine.StartReportingMachineChanges();

    public Task<bool> OpenAsync(Uri url) => Launches.OpenAsync(url, Open);

    public IDisposable WatchUsbDevices() => machine.WatchUsbDevices();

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

    public void RefreshForSchedule() => machine.RefreshForSchedule();

    public MachineState Machine() => machine.Machine();

    public IDisposable KeepAwake() => machine.KeepAwake();

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        machine.Dispose();
        if (monitors is not null)
        {
            monitors.OnItemsChanged -= MonitorsChanged;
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

    private void MonitorsChanged(Gio.ListModel sender, Gio.ListModel.ItemsChangedSignalArgs args) => machine.ExternalDisplayChanged();

    private bool HasExternalDisplay()
    {
        if (monitors is null) return false;
        var hasExternalDisplay = false;
        for (uint index = 0; index < monitors.GetNItems(); index++)
        {
            hasExternalDisplay |= MachineStates.IsExternalDisplay((monitors.GetObject(index) as Gdk.Monitor)?.GetConnector());
        }

        return hasExternalDisplay;
    }
}
