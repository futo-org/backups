using System.Runtime.InteropServices;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Debug;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.DBus;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Presentation.Mock;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux;

public sealed class LinuxApp : IDisposable
{
    public const string Id = "org.futo.Backups";
    public const string BackgroundArgument = "--background";
    public const string MockArgument = "--mock";
    public const string GResourceName = "org.futo.Backups.gresource";
    public const string MockLaunchVariable = "FUTO_BACKUPS_MOCK_LAUNCH";
    public const string MockHelperBusVariable = "FUTO_BACKUPS_MOCK_HELPER_BUS";

    public static readonly TimeSpan DraftSaveLimit = TimeSpan.FromSeconds(10);

    private readonly Adw.Application application;
    private readonly bool mock;
    private readonly WindowHost host = new();
    private readonly DesktopAutostart autostart;
    private InstanceLock? instance;
    private LinuxPlatform? platform;
    private AppServices? services;
    private MainWindow? window;
    private StartupCrashWindow? crash;
    private Actions? actions;
    private MockDriver? driver;
    private TextContrast? contrast;
    private bool? mockLoginItemsTargetActive;
    private uint scheduler;
    private bool confirmingQuit;
    private bool quitting;
    private bool failedToStart;

    private LinuxApp(bool mock, bool startedAtLogin)
    {
        this.mock = mock;
        autostart = new DesktopAutostart(Environment.GetEnvironmentVariable(DesktopAutostart.CurrentDesktopVariable), startedAtLogin);
        application = Adw.Application.New(Id, Gio.ApplicationFlags.HandlesCommandLine);
        application.OnStartup += (_, _) => StartOrQuit();
        application.OnCommandLine += (_, args) =>
        {
            using var commandLine = args.CommandLine;
            if (!commandLine.GetArguments(out int _).Contains(BackgroundArgument))
            {
                ShowWindow();
            }
            else if (commandLine.GetIsRemote())
            {
                autostart.MarkStartedAtLogin();
            }

            if (Versions.GLib(80))
            {
                commandLine.Done();
            }

            return 0;
        };
        application.OnActivate += (_, _) => ShowWindow();
    }

    public static LinuxApp? Current { get; private set; }

    public LinuxPlatform? Platform => services?.Platform;

    public static int Run(string[] args)
    {
        RegisterResources();
        Current = new LinuxApp(args.Contains(MockArgument), args.Contains(BackgroundArgument));
        var status = Current.application.RunWithSynchronizationContext([Environment.ProcessPath ?? Id, .. args]);
        return Current.failedToStart ? 1 : status;
    }

    public static void OnSignal(PosixSignalContext context)
    {
        if (Current is not { services: { } services } app) return;
        context.Cancel = true;
        services.Model.MarkShutDownInterrupted();
        services.Platform.Post(() => app.QuitApp(interrupted: true));
    }

    public static QuitPrompt QuitPromptFor(bool running, bool changingKey, bool showsFlowPage, bool scheduled) => (running, changingKey, showsFlowPage, scheduled) switch
    {
        (true, _, _, _) => QuitPrompt.WhileRunning,
        (_, true, _, _) => QuitPrompt.WhileChangingKey,
        (_, _, false, true) => QuitPrompt.StopsSchedule,
        _ => QuitPrompt.None,
    };

    public void ShowWindow()
    {
        if (crash is not null)
        {
            crash.Window.Present();
            return;
        }

        if (window is null || quitting) return;
        if (services?.Tray is { ActivationToken: { } token } tray)
        {
            tray.ActivationToken = null;
            window.Window.SetStartupId(token);
        }

        window.Window.Present();
        window.WindowShown();
        RefreshLoginItemsIfSettingsShown();
    }

    public void ShowAbout()
    {
        if (services is null || services.Dialogs.IsBusy) return;
        services.Dialogs.Present(AboutDialog.Create(services));
    }

    public void ShowShortcuts()
    {
        if (services is null || services.Dialogs.IsBusy) return;
        ShortcutsDialog.Present(services.Dialogs);
    }

    public void RequestQuit() => _ = Guard.Task(ConfirmQuitAsync());

    public void QuitApp(bool interrupted = false) => _ = Guard.Task(QuitAppAsync(saveDrafts: true, interrupted));

    public static async Task<bool> MayQuitAsync(Task saving, Func<IReadOnlyList<string>> unsaved, Func<Task<bool>> quitAnyway, TimeSpan limit)
    {
        try
        {
            await saving.WaitAsync(limit);
        }
        catch (TimeoutException)
        {
            Log.Warn("checking for unsaved settings before the server confirmed a settings change");
        }

        return unsaved().Count == 0 || await quitAnyway();
    }

    internal void SetMockLoginItemsTargetActive(bool active) => mockLoginItemsTargetActive = active;

    internal Task ReadLoginItemsAsync() => autostart.RefreshAsync(() => mockLoginItemsTargetActive is { } active
        ? Task.FromResult(active)
        : new SystemdUser(DBusConnection.Session).IsActiveAsync(DesktopAutostart.Target));

    private void RefreshLoginItemsIfSettingsShown()
    {
        if (quitting || window?.CurrentPage != MainWindow.Settings || (mock && mockLoginItemsTargetActive is null)) return;
        _ = Guard.Task(ReadLoginItemsAsync());
    }

    public static async Task ShutDownAfterSavingAsync(Task saving, Func<IReadOnlyList<string>> unsaved, Func<Task> shutDown, TimeSpan limit)
    {
        try
        {
            await saving.WaitAsync(limit);
        }
        catch (TimeoutException)
        {
            Log.Warn("quitting before the server confirmed a settings change");
        }
        finally
        {
            if (UnsavedWarning(unsaved()) is { } warning)
            {
                Log.Warn(warning);
            }

            await shutDown();
        }
    }

    public static string? UnsavedWarning(IReadOnlyList<string> unsaved) => unsaved.Count == 0 ? null : $"quitting without saving the {string.Join(", ", unsaved)}";

    public void Dispose()
    {
        actions?.Dispose();
        driver?.Dispose();
        window?.Dispose();
        crash?.Dispose();
        contrast?.Dispose();
    }

    private static void RegisterResources()
    {
        using var stream = typeof(LinuxApp).Assembly.GetManifestResourceStream(GResourceName);
        if (stream is null) return;
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        Gio.Functions.ResourcesRegister(Gio.Resource.NewFromData(GLib.Bytes.New(buffer.ToArray())));
    }

    private void StartOrQuit()
    {
        application.Hold();
        try
        {
            var directories = XdgDirectories.Current();
            instance = InstanceLock.TryAcquire(directories.AppConfig);
            if (instance is null)
            {
                quitting = true;
                Log.Warn("FUTO Backups is already running for this user");
                application.Release();
                application.Quit();
                return;
            }

            Start(directories);
        }
        catch (Exception error)
        {
            failedToStart = true;
            quitting = true;
            Guard.LogCrash(error);
            Console.Error.WriteLine($"futo-backups could not start: {error.Message}");
            platform?.Dispose();
            services = null;
            ShowStartupCrash(error);
        }
    }

    private void ShowStartupCrash(Exception error)
    {
        try
        {
            crash = StartupCrashWindow.Show(application, error);
        }
        catch (Exception unshown)
        {
            Guard.LogCrash(unshown);
            application.Quit();
        }
        finally
        {
            application.Release();
        }
    }

    private void Start(XdgDirectories directories)
    {
        var main = SynchronizationContext.Current ?? throw new InvalidOperationException("GirCore did not install the main-loop synchronization context");
        Bindings.MainThreadId = Environment.CurrentManagedThreadId;
        Gtk.Window.SetDefaultIconName(Id);
        AppIcons.Register();
        contrast = TextContrast.Raise();
        platform = new LinuxPlatform(main, application, host, () => services?.Status.StatusTitle ?? Text.CommonAppName, directories, DBusConnection.System, DBusConnection.Session);
        Log.Record("FUTO Backups started");
        LinuxSecretStore? secrets = null;
        AppModel model;
        DiskSnapshotSources disks;
        if (mock)
        {
            var sessionHelper = Environment.GetEnvironmentVariable(MockHelperBusVariable) == "session";
            platform.Diagnostics = new LinuxDiagnosticReport(sessionHelper ? new SnapshotHelper(DBusConnection.Session) : null, Log.Recent);
            var mockDisks = new MockDiskSnapshots(platform.Home);
            disks = sessionHelper
                ? EngineComposition.DiskSnapshots(DBusConnection.Session)
                : new DiskSnapshotSources(mockDisks, mockDisks);
            model = MockServices.Model(platform, usePlatformInteractions: true, mounts: disks.Mounts, speedTestImages: EngineComposition.SpeedTestImages(platform));
        }
        else
        {
            disks = EngineComposition.DiskSnapshots(DBusConnection.System);
            (model, secrets) = Composition.RealModel(platform, directories, DBusConnection.Session, disks);
        }

        Guard.Attach(model, main);
        var known = LinuxKnownFolders.Load(directories);
        services = AppServices.Create(model, platform, application, host, known, secrets?.Storage ?? SecretStorage.Keyring, tag => window?.RevealPage(tag), RequestQuit, () => StartAsync(model, secrets), UpdateFeed.Configured(mock, MockServices.Folder), disks, autostart);
        if (mock)
        {
            services.ReportClipboard = new MockReportClipboard();
        }

        platform.Open = services.Browser.LaunchAsync;
        services.Dialogs.ShowAbout = ShowAbout;
        services.Dialogs.ShowExclusions = () => ExclusionListDialog.ShowAsync(services);
        services.Dialogs.Browse = snapshot => SnapshotBrowserDialog.ShowAsync(services, snapshot);
        WireDestructiveFlows(services);
        window = new MainWindow(application, services);
        host.Window = window.Window;
        host.Show = ShowWindow;
        window.Window.OnCloseRequest += (_, _) => CloseRequested();
        if (mock && Environment.GetEnvironmentVariable(MockLaunchVariable) == "crash")
        {
            throw new InvalidOperationException("A mock failure before the window is shown");
        }

        actions = Actions.Register(application, window, services, this);
        window.PageChanged += actions.Refresh;
        window.PageChanged += RefreshLoginItemsIfSettingsShown;
        if (mock)
        {
            driver = MockDriver.Register(application, window, services, this);
        }

        services.Tray = TrayController.Start(services, DBusAddress.Session, ShowWindow, RequestQuit);
        if (!mock || Environment.GetEnvironmentVariable(MockLaunchVariable) != "hold")
        {
            _ = Guard.Task(StartAsync(model, secrets));
        }

        if (!mock)
        {
            _ = Guard.Task(ReadHelperVersionAsync(services));
            _ = Guard.Task(ReadLoginItemsAsync());
        }
    }

    private static void WireDestructiveFlows(AppServices services)
    {
        services.Dialogs.ShowChangeRecoveryKey = () => ChangeRecoveryKeyDialog.ShowAsync(services);
        services.Dialogs.ShowUnlink = () => UnlinkDialog.ShowAsync(services);
        services.Dialogs.ShowDeleteBackup = () => DeleteBackupDialog.ShowAsync(services);
        services.Platform.AskToRevealWithoutOwnerCheck = () => OwnerCheckAlert.AskAsync(services.Dialogs, services.SecretStorage);
    }

    private async Task StartAsync(AppModel model, LinuxSecretStore? secrets)
    {
        if (secrets is not null)
        {
            await secrets.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey, SecretKey.PendingKeyRotation]);
            if (quitting || services is null) return;
            services.SecretStorage = secrets.Storage;
        }

        try
        {
            await model.StartAsync();
        }
        finally
        {
            secrets?.EndStartup();
            StartTicking();
        }

        if (model.SessionLoaded)
        {
            model.Tick();
        }
    }

    private void StartTicking()
    {
        if (scheduler != 0 || quitting || services is null || !services.Model.SessionLoaded) return;
        var platform = services.Platform;
        platform.StartReportingMachineChanges();
        var updater = services.Updater;
        scheduler = GLib.Functions.TimeoutAddSeconds(GLib.Constants.PRIORITY_DEFAULT, 60, Guard.Source(
            () =>
            {
                platform.RefreshForSchedule();
                updater.MaybeCheckInBackground(DateTimeOffset.Now);
                return true;
            },
            keepAfterError: true));
    }

    private static async Task ReadHelperVersionAsync(AppServices services)
    {
        var helper = new SnapshotHelper(DBusConnection.System);
        try
        {
            services.HelperVersion = await helper.IsAvailableAsync() ? await helper.VersionAsync() : null;
        }
        catch (DBusExceptionBase)
        {
            services.HelperVersion = null;
        }
    }

    private bool CloseRequested()
    {
        if (services is null) return false;
        window?.HideRecoveryKey();
        if (services.Shell.ShowsFlowPage && !services.Tray!.IsRegistered && services.Model.Activity is null)
        {
            RequestQuit();
            return true;
        }

        return false;
    }

    private static QuitPrompt QuitPromptOf(AppServices services) => QuitPromptFor(
        running: services.Status.ShowsCancelAction,
        changingKey: services.Model.Activity == ActivityPhase.ChangingRecoveryKey,
        showsFlowPage: services.Shell.ShowsFlowPage,
        scheduled: !LocalReset.IsRunning(services.Model) && services.Model.NextRun is not null);

    private async Task ConfirmQuitAsync()
    {
        if (quitting || confirmingQuit || services is not { } current || window is not { } shown) return;
        confirmingQuit = true;
        try
        {
            var quit = await MayQuitAsync(shown.CommitDraftsAsync(), shown.UnsavedSettings, () =>
            {
                if (quitting) return Task.FromResult(false);
                ShowWindow();
                shown.RevealPage(MainWindow.Settings);
                return Alerts.QuitWithUnsavedSettingsAsync(current.Dialogs);
            }, DraftSaveLimit);
            if (!quit || quitting) return;

            var prompt = QuitPromptOf(current);
            if (prompt != QuitPrompt.None)
            {
                ShowWindow();
            }

            if (prompt == QuitPrompt.StopsSchedule)
            {
                if (!await Alerts.QuitAsync(current.Dialogs) || quitting) return;
                prompt = QuitPromptOf(current);
            }

            switch (prompt)
            {
                case QuitPrompt.WhileRunning:
                    if (!await Alerts.QuitWhileRunningAsync(current.Dialogs, current.Status.IsRestoring)) return;
                    break;
                case QuitPrompt.WhileChangingKey:
                    await Alerts.NoticeAsync(current.Dialogs, Text.CommonAppName, Text.ErrorKeyChangeRunning, Text.CommonClose);
                    return;
            }

            await QuitAppAsync(saveDrafts: false, interrupted: false);
        }
        finally
        {
            confirmingQuit = false;
        }
    }

    private async Task QuitAppAsync(bool saveDrafts, bool interrupted)
    {
        if (quitting || services is null || window is null) return;
        quitting = true;
        var model = services.Model;
        model.BeginShutDown(interrupted);
        if (scheduler != 0)
        {
            GLib.Functions.SourceRemove(scheduler);
            scheduler = 0;
        }

        services.Model.CancelBackupDeletion();
        await LocalReset.SettledAsync(services.Model);
        window.Window.SetVisible(false);
        if (services.Tray is { } tray)
        {
            await tray.DisposeAsync();
        }

        try
        {
            await ShutDownAfterSavingAsync(saveDrafts ? window.SaveDraftsAsync() : Task.CompletedTask, window.UnsavedSettings, () => model.ShutDownAsync(interrupted), DraftSaveLimit);
        }
        finally
        {
            services.Platform.Dispose();
            services.Snapshots.Dispose();
            var toplevel = window.Window;
            Dispose();
            toplevel.SetHideOnClose(false);
            toplevel.Destroy();
            Guard.Detach();
            application.Release();
            application.Quit();
        }
    }
}
