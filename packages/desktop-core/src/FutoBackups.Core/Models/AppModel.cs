using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Models;

public abstract record LoginState
{
    public sealed record Idle : LoginState;

    public sealed record Waiting(string UserCode, Uri Url) : LoginState;

    public sealed record Finishing : LoginState;

    public sealed record Failed(string Message) : LoginState;
}

public enum SnapshotsLoad
{
    NotLoaded,
    Loading,
    Loaded,
    Failed,
}

public abstract record RecoveryKeyStep
{
    public sealed record Save : RecoveryKeyStep;

    public sealed record Confirm : RecoveryKeyStep;

    public sealed record ImportKey : RecoveryKeyStep;

    public sealed record ChooseRepository(IReadOnlyList<RemoteRepository> Repositories) : RecoveryKeyStep;

    public sealed record RepositoryKey(RemoteRepository Repository, IReadOnlyList<RemoteRepository> Among, bool StoredKeyFailed) : RecoveryKeyStep;

    public sealed record NewBackupKey(IReadOnlyList<RemoteRepository> Repositories) : RecoveryKeyStep;
}

public abstract record BackupDeletionState
{
    public sealed record Idle : BackupDeletionState;

    public sealed record Starting : BackupDeletionState;

    public sealed record ConfirmingInBrowser(Uri Url) : BackupDeletionState;

    public sealed record RemovingThisPc : BackupDeletionState;

    public sealed record PcStillLinked(IReadOnlyList<RemoteRepository> OtherRepositories, string? Detail) : BackupDeletionState;

    public sealed record Failed(string Message) : BackupDeletionState;

    public bool IsRunning => this is Starting or ConfirmingInBrowser or RemovingThisPc;
}

public sealed record Completion(string Title, string Message, StatusTint Tint);

public sealed record RecoveryKeyRead(string? Key, string? Failure);

public enum StartupReportState
{
    NotSent,
    Sending,
    Sent,
    NeedsSignIn,
    Failed,
}

public enum OwnerCheck
{
    Confirmed,
    Declined,
    Unavailable,
}

public abstract record KeyChange
{
    public sealed record Changed(KeyRotationOutcome Outcome) : KeyChange;

    public sealed record Declined : KeyChange;

    public sealed record Failed(string Message) : KeyChange;
}

public interface IPlatform
{
    DesktopPlatform Desktop { get; }

    string ComputerName { get; }

    string Home { get; }

    string AppVersion { get; }

    IDiagnosticReport? Diagnostics => null;

    bool AllowsServerSelection { get; }

    void Post(Action action);

    Task<bool> OpenAsync(Uri url);

    void ShowFailureNotification(FailureNotice notice);

    void WithdrawFailureNotifications();

    bool LaunchAtLogin { get; set; }

    Task<OwnerCheck> ConfirmOwnerAsync(string message);

    MachineState Machine();

    IDisposable KeepAwake();

    IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths) => [.. paths];

    IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders) => [];

    event Action? MachineChanged;
}

public sealed partial class AppModel : ObservableObject, IDisposable
{
    private readonly IBackupEngine? engine;
    private Task scheduleReport = Task.CompletedTask;
    private readonly IAccountService account;
    private readonly ConfigStore store;
    private readonly ConfigWriter writer;
    private readonly LocalFiles files;
    private readonly IPlatform platform;
    private readonly string? missingHelperText;
    private readonly IReadOnlyList<TimeSpan> retryDelays;
    private volatile bool configNeedsMovingAside;
    private bool needsProductionSignOut;
    private volatile Uri? savedServerUrl;
    private Task requiredConfigWrites = Task.CompletedTask;
    private bool configWriteInProgress;
    private bool configWriteDeferred;
    private int sessionGeneration;
    private int snapshotsGeneration;
    private int snapshotsRequest;
    private int snapshotsShown;
    private readonly HashSet<int> snapshotsPending = [];
    private SnapshotsLoad snapshotsSettled;
    private string? sessionToken;
    private CancellationTokenSource? operation;
    private Task? operationTask;
    private bool shuttingDown;
    private bool settingsPersistenceClosed;
    private volatile bool shutDownInterrupted;

    public AppModel(IBackupEngine? engine, IAccountService account, ConfigStore store, LocalFiles files, IPlatform platform, string? missingHelperText, IReadOnlyList<TimeSpan>? retryDelays = null, AutomaticSpeedTests? automaticSpeedTests = null)
    {
        this.engine = engine;
        this.account = account;
        this.store = store;
        this.files = files;
        this.platform = platform;
        this.missingHelperText = missingHelperText;
        this.retryDelays = retryDelays ?? BackupRetry.Delays;
        this.automaticSpeedTests = automaticSpeedTests;
        writer = new ConfigWriter(WriteConfig, error => platform.Post(() => LastError = ConfigWriteFailure(error)));
        Machine = platform.Machine();
        platform.MachineChanged += () => platform.Post(Tick);
        var loaded = AppConfig.Defaults(platform.ComputerName, platform.Home, platform.Desktop);
        RunRecord? interruptedRun = null;
        var changed = false;
        try
        {
            loaded = store.Load(platform.ComputerName, platform.Home, platform.Desktop);
            savedServerUrl = loaded.ServerUrl;
            loaded = loaded.AddingNewDefaultExcludes(platform.Home, platform.Desktop, out changed);
            if (!platform.AllowsServerSelection && !loaded.IsProductionServer)
            {
                loaded = loaded.SwitchingServer(AppConfig.ProductionServerUrl);
                needsProductionSignOut = true;
            }

            if (loaded.ActiveRunStartedAt is { } interrupted)
            {
                loaded = loaded with
                {
                    ActiveRunStartedAt = null,
                    LastRun = new RunRecord { StartedAt = interrupted, FinishedAt = interrupted, Status = BackupStatus.Incomplete },
                    Runs = RunHistory.Adding(loaded.Runs, new RunEntry(RunKind.Backup, BackupStatus.Incomplete, interrupted, interrupted)),
                };
                interruptedRun = loaded.LastRun;
                changed = true;
            }
        }
        catch (Exception error)
        {
            ConfigLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotLoadSettings, error.Message);
            configNeedsMovingAside = true;
        }

        Config = loaded;
        if (changed)
        {
            SaveConfig();
        }

        if (interruptedRun is not null)
        {
            ShowCompletion(interruptedRun);
        }

        if (Config.OnboardingCompletedAt is null && Config.Folders.Count > 0)
        {
            UpdateConfig(config => config with { OnboardingCompletedAt = DateTimeOffset.Now });
        }

        RecomputeNextRun();
    }

    [ObservableProperty] public partial AppConfig Config { get; private set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(AttachedUsbDevices))]
    public partial MachineState Machine { get; private set; }

    [ObservableProperty] public partial AuthInfo? Account { get; private set; }

    [ObservableProperty] public partial LoginState Login { get; private set; } = new LoginState.Idle();

    [ObservableProperty] public partial ActivityPhase? Activity { get; private set; }

    [ObservableProperty] public partial bool IsCancelling { get; private set; }

    [ObservableProperty] public partial IReadOnlyList<BackupCondition> WaitingFor { get; private set; } = [];

    [ObservableProperty] public partial BackupProgress? Progress { get; private set; }

    [ObservableProperty] public partial UploadSpeed? Speed { get; private set; }

    [ObservableProperty] public partial RestoreStep? Restore { get; private set; }

    [ObservableProperty] public partial IReadOnlyList<Snapshot> Snapshots { get; private set; } = [];

    [ObservableProperty] public partial SnapshotsLoad SnapshotsLoad { get; private set; }

    [ObservableProperty] public partial string? SnapshotsError { get; private set; }

    [ObservableProperty] public partial string? LastError { get; set; }

    [ObservableProperty] public partial string? BusyRefusal { get; private set; }

    [ObservableProperty] public partial DateTimeOffset? NextRun { get; private set; }

    [ObservableProperty] public partial BackupRetry? Retry { get; private set; }

    [ObservableProperty] public partial bool SignedIn { get; private set; }

    [ObservableProperty] public partial bool HasSession { get; private set; }

    [ObservableProperty] public partial bool HasMasterKey { get; private set; }

    [ObservableProperty] public partial bool SessionLoaded { get; private set; }

    [ObservableProperty] public partial bool SessionExpired { get; private set; }

    [ObservableProperty] public partial string? ConfigLoadFailure { get; set; }

    [ObservableProperty] public partial string? SessionLoadFailure { get; private set; }

    [ObservableProperty] public partial RecoveryKeyStep? RecoveryKeyStep { get; private set; }

    [ObservableProperty] public partial IReadOnlyDictionary<string, StoredKeyCheck> EnteredKeyChecks { get; private set; } = new Dictionary<string, StoredKeyCheck>();

    [ObservableProperty] public partial IReadOnlyDictionary<string, StoredKeyCheck> StoredKeyChecks { get; private set; } = new Dictionary<string, StoredKeyCheck>();

    [ObservableProperty] public partial IReadOnlyList<string> RestoredFolders { get; set; } = [];

    [ObservableProperty] public partial bool RestoreStoppedEarly { get; private set; }

    [ObservableProperty] public partial DateTimeOffset? RestoreStartedAt { get; private set; }

    [ObservableProperty] public partial BackupDeletionState BackupDeletion { get; private set; } = new BackupDeletionState.Idle();

    [ObservableProperty] public partial bool IsResetting { get; private set; }

    [ObservableProperty] public partial Completion? Completion { get; set; }

    [ObservableProperty] public partial long? RepositorySize { get; private set; }

    [ObservableProperty] public partial bool RepositorySizeEstimated { get; private set; }

    [ObservableProperty] public partial RemoteRepository? ThisRepository { get; private set; }

    [ObservableProperty] public partial bool WaitingForWriteOnceOff { get; private set; }

    [ObservableProperty] public partial IReadOnlyList<RemoteRepository> OtherDevices { get; private set; } = [];

    [ObservableProperty] public partial bool MissingOnService { get; private set; }

    [ObservableProperty] public partial int? AutomaticConnections { get; private set; }

    public string? MissingHelperText => missingHelperText;

    public string? StartupFailure => ConfigLoadFailure ?? SessionLoadFailure ?? missingHelperText;

    [ObservableProperty] public partial StartupReportState StartupReport { get; private set; }

    public DesktopPlatform Desktop => platform.Desktop;

    public void Post(Action action) => platform.Post(action);

    private PathStyle Style => platform.Desktop.PathStyle;

    public string Home => platform.Home;

    public string AppVersion => platform.AppVersion;

    public bool AllowsServerSelection => platform.AllowsServerSelection;

    public bool IsMissingRecoveryKey => SignedIn && IsRecoveringLostKey;

    public bool IsRecoveringLostKey => Config.RepositoryId is not null && !HasMasterKey;

    public bool CanImportRecoveryKey => Config.RepositoryId is null || !HasMasterKey;

    public bool NeedsOnboarding => Core.Onboarding.OnboardingConfig.NeedsOnboarding(Config);

    public bool CanBackUpNow => SignedIn && HasSession && Config.Folders.Count > 0 && Activity is null && operationTask is null && !IsResetting && !BackupDeletion.IsRunning && !IsMissingRecoveryKey && engine is not null && !shuttingDown;

    public bool CanCancelActivity => operationTask is not null && !IsCancelling && Activity?.IsCancellable() == true;

    public bool CanRestore => Activity is null && operationTask is null && SignedIn && HasSession && !IsResetting && !BackupDeletion.IsRunning && !IsMissingRecoveryKey && !shuttingDown;

    public bool CanChangeRecoveryKey => engine is not null && SignedIn && HasSession && HasMasterKey && Config.RepositoryId is not null && Activity is null && operationTask is null && !IsResetting && !BackupDeletion.IsRunning && !shuttingDown;

    public string? RestoreUnavailableReason => CanRestore ? null : RestoreRefusal;

    private bool OperationRunning => Activity is not null || operationTask is not null || IsResetting || backupDeletion is not null || BackupDeletion.IsRunning;

    private string? RestoreRefusal
    {
        get
        {
            if (OperationRunning) return BusyText;
            if (engine is null) return missingHelperText;
            if (!HasSession) return Text.CommonNotSignedIn;
            if (!SignedIn) return Text.ErrorFinishSetupFirst;
            if (IsMissingRecoveryKey) return Text.ErrorMissingKey;
            return Config.RepositoryId is null ? Text.ErrorNoRepositoryYet : null;
        }
    }

    private string BusyText => Activity switch
    {
        ActivityPhase.Restoring => Text.ErrorRestoreRunning,
        ActivityPhase.ChangingRecoveryKey => Text.ErrorKeyChangeRunning,
        null => Text.ErrorOperationRunning,
        _ => Text.ErrorBackupRunning,
    };

    public void DismissBusyRefusal() => BusyRefusal = null;

    private void SettleBusyRefusal()
    {
        if (BusyRefusal is not null)
        {
            BusyRefusal = OperationRunning ? BusyText : null;
        }
    }

    public string ProtectedText => Snapshots is [{ TotalBytesProcessed: { } bytes }, ..] ? Format.Bytes(bytes) : "—";

    public StatusSummary Status => StatusSummary.For(new StatusInput(
        Activity, IsCancelling, Progress, Restore, Config.Folders, Retry?.Failure ?? Config.LastRun, Config.SchedulePaused, SessionExpired || (SessionLoaded && !HasSession), IsMissingRecoveryKey, ProtectedText, MissingOnService: MissingOnService, MissingHelper: engine is null ? missingHelperText ?? Text.ErrorMissingHelper : null, NextRun: NextRun, SessionUnavailable: SessionLoaded ? null : SessionLoadFailure, LastSuccess: LastBackupInThisRepository, NoBackupFinished: SnapshotsLoad == SnapshotsLoad.Loaded && Snapshots.Count == 0, Retrying: Retry is not null));

    private DateTimeOffset? LastBackupInThisRepository => Snapshots is [var newest, ..] ? RunHistory.FinishOfBackupRunningAt(Config.Runs, newest.Time) ?? newest.Time : null;

    public string? NextBackupBlocker => !HasSession ? Text.NextBackupSignInNeeded : IsMissingRecoveryKey ? Text.NextBackupKeyNeeded : null;

    public IReadOnlyList<UsbDevice> AttachedUsbDevices => Machine.UsbDevices;

    public string NextBackupText
    {
        get
        {
            if (NextBackupBlocker is { } blocker) return blocker;
            if (Activity is not null) return Text.NextBackupRunningNow;
            if (Config.SchedulePaused) return Text.NextBackupPaused;
            if (WaitingFor.Count > 0) return BackupCondition.WaitingText(WaitingFor);
            if (NextRun is not { } next) return Config.Schedule.Kind == ScheduleKind.Custom ? Text.NextBackupNever : Text.ScheduleManual;
            return next <= DateTimeOffset.Now ? Text.NextBackupDueNow : Format.Relative(next);
        }
    }

    public Task StartAsync() => StartAsync(CancellationToken.None);

    public async Task StartAsync(CancellationToken cancellation)
    {
        var generation = sessionGeneration;
        var wasPinnedToAnotherServer = needsProductionSignOut;
        if (wasPinnedToAnotherServer)
        {
            try
            {
                await ChangeSecretsAsync(async () =>
                {
                    await account.Secrets.DeleteAsync(SecretKey.AccessToken);
                    needsProductionSignOut = false;
                    SaveConfig();
                });
            }
            catch (Exception error)
            {
                SessionLoadFailure = account.Secrets.FailureMessage(error);
                return;
            }
        }

        if (generation != sessionGeneration || IsResetting || shuttingDown) return;

        string? storedToken;
        bool storedMasterKey;
        try
        {
            storedToken = configNeedsMovingAside || wasPinnedToAnotherServer ? null : account.Secrets.Get(SecretKey.AccessToken);
            storedMasterKey = engine?.StoredMasterKey() is not null;
        }
        catch (Exception error)
        {
            SessionLoadFailure = account.Secrets.FailureMessage(error);
            return;
        }

        SessionLoadFailure = null;
        sessionToken = storedToken;
        HasSession = sessionToken is not null;
        HasMasterKey = storedMasterKey;
        SignedIn = HasSession && Config.RepositoryId is not null && Config.RecoveryKeyConfirmedAt is not null;
        if (HasSession && !SignedIn)
        {
            ContinueSetup();
        }

        SessionLoaded = true;
        _ = RefreshAnnouncementsAsync();
        if (HasSession)
        {
            await RefreshAccountAsync(storedToken);
        }

        if (SignedIn)
        {
            await FinishPendingKeyRotationAsync();
        }

        if (SignedIn && HasSession)
        {
            await RefreshSnapshotsAsync(cancellation);
        }
    }

    private void ReportSchedule()
    {
        if (shuttingDown || engine is null || !HasSession) return;
        scheduleReport = ReportScheduleAsync(engine, Config);
    }

    private static async Task ReportScheduleAsync(IBackupEngine engine, AppConfig snapshot)
    {
        try
        {
            await engine.ReportScheduleAsync(snapshot, TimeZoneInfo.Local);
        }
        catch (Exception)
        {
        }
    }

    public void Tick()
    {
        RunDueBackup();
        platform.Post(TestSpeedWhenDue);
    }

    private void RunDueBackup()
    {
        TimeZoneInfo.ClearCachedData();
        Machine = platform.Machine();
        RecomputeNextRun();
        RefreshAnnouncementsWhenDue();
        ReportSchedule();

        if (shuttingDown || engine is null || Config.RepositoryId is null || Config.Folders.Count == 0 || operationTask is not null || Config.SchedulePaused)
        {
            ShowWaiting([]);
            return;
        }

        if (!HasSession || !SignedIn || IsMissingRecoveryKey)
        {
            ShowWaiting([]);
            BackupFailureReason? blocked = !HasSession ? BackupFailureReason.SignedOut : IsMissingRecoveryKey ? BackupFailureReason.MissingRecoveryKey : null;
            if (blocked is { } reason && Config.Schedule.IsDue(Config.ScheduleReference, DateTimeOffset.Now, TimeZoneInfo.Local))
            {
                AfterBackup(new BackupRunOutcome.Failed(reason), true);
            }

            return;
        }

        if (Config.ScheduleReference is null)
        {
            UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now });
            RecomputeNextRun();
            ShowWaiting([]);
            return;
        }

        if (Retry is { } retry)
        {
            if (DateTimeOffset.Now >= retry.NotAfter)
            {
                EndRetry(true);
            }
            else if (DateTimeOffset.Now < retry.At)
            {
                ShowWaiting([]);
                return;
            }
        }

        var decision = ScheduledRunDecision.For(Config, DateTimeOffset.Now, TimeZoneInfo.Local, () => Machine);
        if (decision is ScheduledRunDecision.Wait wait)
        {
            RecordWaitingForConditions(true);
            ShowWaiting(wait.Unmet);
            return;
        }

        RecordWaitingForConditions(false);
        ShowWaiting([]);
        switch (decision)
        {
            case ScheduledRunDecision.Run:
                BackUpNow(true);
                break;
            case ScheduledRunDecision.RunAnyway runAnyway:
                Report("Running scheduled backup without its conditions", new() { ["unmet"] = runAnyway.Unmet.Select(condition => condition.TelemetryName).ToArray() });
                BackUpNow(true);
                break;
        }
    }

    private void ShowWaiting(IReadOnlyList<BackupCondition> conditions)
    {
        if (WaitingFor.SequenceEqual(conditions)) return;
        WaitingFor = conditions;
        OnPropertyChanged(nameof(NextBackupText));
    }

    private void RefreshWaiting()
    {
        var now = DateTimeOffset.Now;
        if (shuttingDown || engine is null || Config.RepositoryId is null || Config.Folders.Count == 0 || operationTask is not null || Config.SchedulePaused
            || !HasSession || !SignedIn || IsMissingRecoveryKey || Config.ScheduleReference is null || (Retry is { } retry && now < retry.At))
        {
            ShowWaiting([]);
            return;
        }

        ShowWaiting(ScheduledRunDecision.For(Config, now, TimeZoneInfo.Local, () => Machine) is ScheduledRunDecision.Wait wait ? wait.Unmet : []);
    }

    private void ForgetWaitingThatNoLongerHolds()
    {
        if (WaitingFor.Count == 0) return;
        if (!Config.SchedulePaused && ScheduledRunDecision.For(Config, DateTimeOffset.Now, TimeZoneInfo.Local, () => Machine) is ScheduledRunDecision.Wait) return;
        ShowWaiting([]);
    }

    private void RecordWaitingForConditions(bool waiting)
    {
        DateTimeOffset? since = waiting ? Config.WaitingForConditionsSince ?? DateTimeOffset.Now : null;
        if (Config.WaitingForConditionsSince == since) return;
        UpdateConfig(config => config with { WaitingForConditionsSince = since });
    }

    public void UpdateConfig(Func<AppConfig, AppConfig> change)
    {
        if (IsResetting && platform.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType) return;

        Config = change(Config);
        SaveConfig();
        OnPropertyChanged(nameof(Status));
    }

    public async Task FlushConfigAsync()
    {
        await requiredConfigWrites;
        await writer.FlushAsync();
    }

    private void SaveConfig()
    {
        if (IsResetting || needsProductionSignOut) return;

        if (configWriteInProgress)
        {
            configWriteDeferred = true;
            return;
        }

        writer.Write(Config, secretWrites);
    }

    private async Task<string?> UpdateConfigOnDiskAsync(Func<AppConfig, AppConfig> change)
    {
        var previous = requiredConfigWrites;
        var completed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        requiredConfigWrites = completed.Task;
        await previous;
        try
        {
            if (IsResetting || settingsPersistenceClosed) return Text.SettingsUnlinking;
            if (needsProductionSignOut) return Text.ErrorCouldNotRemoveSignIn;

            var before = Config;
            var updated = change(before);
            if (ReferenceEquals(before, updated)) return null;

            configWriteInProgress = true;
            try
            {
                await writer.FlushAsync();
                await secretWrites;
                await Task.Run(() => WriteConfig(updated));
            }
            catch (Exception error)
            {
                return LastError = ConfigWriteFailure(error);
            }

            Config = ReferenceEquals(before, Config) ? updated : change(Config);
            OnPropertyChanged(nameof(Status));
            return null;
        }
        finally
        {
            configWriteInProgress = false;
            if (configWriteDeferred)
            {
                configWriteDeferred = false;
                SaveConfig();
            }

            completed.SetResult();
        }
    }

    private static string ConfigWriteFailure(Exception error) =>
        string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotSaveSettings, error.Message);

    private void WriteConfig(AppConfig config)
    {
        if (configNeedsMovingAside)
        {
            if (store.MoveAside(DateTimeOffset.Now) is { } moved)
            {
                platform.Post(() => ConfigLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorKeptUnreadableFile, ConfigLoadFailure, Path.GetFileName(moved)));
            }

            configNeedsMovingAside = false;
        }

        store.Save(config);
        savedServerUrl = config.ServerUrl;
    }

    private void RecomputeNextRun()
    {
        NextRun = Config.SchedulePaused ? null : Retry?.At ?? Config.Schedule.NextRun(Config.ScheduleReference, DateTimeOffset.Now, TimeZoneInfo.Local);
        ForgetWaitingThatNoLongerHolds();
        OnPropertyChanged(nameof(NextBackupText));
    }

    partial void OnRetryChanged(BackupRetry? value) => RecomputeNextRun();

    private string? Message(Exception error, string? token)
    {
        if (ErrorMessage.SignsOut(error))
        {
            ExpireSession(token);
        }

        return ErrorMessage.Text(error, Config.ServerDisplayName);
    }

    private bool MayHaveEndedTheSession(Exception error) =>
        HasSession && !ErrorMessage.IsCancellation(error) && !ErrorMessage.SignsOut(error) && BackupFailureReasons.From(error) == BackupFailureReason.SignedOut;

    private void ExpireSession(string? token)
    {
        if (!HasSession || token is null || token != sessionToken) return;
        SessionExpired = true;
        sessionToken = null;
        HasSession = false;
        ForgetSpeedTests();
        LastError = null;
        _ = ForgetSignInAsync(token);
        ResetAnnouncements();
        _ = AbandonRetryAsync();
    }

    protected override void OnPropertyChanged(System.ComponentModel.PropertyChangedEventArgs e)
    {
        base.OnPropertyChanged(e);
        if (e.PropertyName is nameof(Activity) or nameof(Progress) or nameof(Restore) or nameof(IsCancelling) or nameof(Snapshots) or nameof(SnapshotsLoad) or nameof(SignedIn) or nameof(HasSession) or nameof(SessionLoaded) or nameof(SessionLoadFailure) or nameof(HasMasterKey) or nameof(SessionExpired) or nameof(MissingOnService) or nameof(NextRun) or nameof(Retry))
        {
            base.OnPropertyChanged(new System.ComponentModel.PropertyChangedEventArgs(nameof(Status)));
        }

        if (e.PropertyName is nameof(Config) or nameof(SignedIn) or nameof(HasSession) or nameof(HasMasterKey) or nameof(Activity) or nameof(IsResetting) or nameof(BackupDeletion))
        {
            NotifyOperationChanged();
        }
    }

    public void ReportUnhandledError(Exception error, string source) => Report("Unhandled error", new() { ["source"] = source, ["error"] = error });

    internal void Report(string summary, Dictionary<string, object?>? data = null, bool force = false)
    {
        if ((!force && Config.TelemetryConsentedAt is null) || sessionToken is not { } token) return;
        var serverUrl = Config.ServerUrl;
        var log = new Telemetry(platform.Desktop.TelemetryClient).Log(summary, data ?? [], platform.AppVersion);
        _ = Task.Run(async () =>
        {
            try
            {
                await SubmitLogAsync(serverUrl, token, log);
            }
            catch (Exception)
            {
            }
        });
    }

    public async Task SendStartupReportAsync()
    {
        if (StartupFailure is not { } failure || StartupReport is StartupReportState.Sending or StartupReportState.Sent) return;
        if (sessionToken is not { } token)
        {
            StartupReport = StartupReportState.NeedsSignIn;
            return;
        }

        StartupReport = StartupReportState.Sending;
        try
        {
            await SubmitLogAsync(Config.ServerUrl, token, new Telemetry(platform.Desktop.TelemetryClient).Log("Bootstrap error", new Dictionary<string, object?> { ["error"] = failure, ["sentByUser"] = true }, platform.AppVersion));
            StartupReport = StartupReportState.Sent;
        }
        catch (Exception)
        {
            StartupReport = StartupReportState.Failed;
        }
    }

    private async Task SubmitLogAsync(Uri server, string token, StructuredLog log)
    {
        var client = await account.ClientAsync(server, token);
        await client.SubmitStructuredLogAsync(log);
    }

    private async Task RefreshAccountAsync(string? token)
    {
        if (token is null || token != sessionToken) return;
        var generation = sessionGeneration;
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, token);
            var info = await client.MeAsync();
            if (generation != sessionGeneration || token != sessionToken) return;
            Account = info;
            SessionExpired = false;
        }
        catch (Exception error)
        {
            if (generation != sessionGeneration || token != sessionToken) return;
            if (Message(error, token) is { } text && !SessionExpired)
            {
                LastError = text;
            }
        }
    }

    public Task StorageRefresh { get; private set; } = Task.CompletedTask;

    public async Task RefreshStorageAsync()
    {
        if (!SignedIn || Config.RepositoryId is not { } repositoryId || sessionToken is not { } listedWith) return;
        var requestedWith = listedWith;
        var serverUrl = Config.ServerUrl;
        var generation = sessionGeneration;
        try
        {
            var server = await account.ResolveAsync(serverUrl);
            if (generation != sessionGeneration || Config.RepositoryId != repositoryId) return;
            AutomaticConnections = Core.Engine.BackupEngine.ResolvedConnections(Config with { UploadConnections = null }, server.ConfigFor(null, null), Environment.ProcessorCount);
            var client = await account.ClientAsync(serverUrl, listedWith);
            if (generation != sessionGeneration) return;
            var repositories = await client.ListRepositoriesAsync();
            if (generation != sessionGeneration || Config.RepositoryId != repositoryId) return;
            ThisRepository = repositories.FirstOrDefault(repository => repository.Id == repositoryId);
            if (server.Sites.Count > 0)
            {
                var repositoryConfig = server.ConfigFor(ThisRepository?.SiteCode, ThisRepository?.StorageClusterCode);
                AutomaticConnections = Core.Engine.BackupEngine.ResolvedConnections(Config with { UploadConnections = null }, repositoryConfig, Environment.ProcessorCount);
            }

            if (ThisRepository is not null && Config.AccountId is null)
            {
                _ = LearnAccountOwningBackupAsync(client, listedWith, repositoryId);
            }

            if (ThisRepository is { } current && current.Worm != Config.IsWriteOnce)
            {
                UpdateConfig(config => config with { WriteOnce = current.Worm });
            }

            if (ThisRepository is { Worm: false })
            {
                WaitingForWriteOnceOff = false;
            }

            var measured = ThisRepository?.SizeBytes;
            OtherDevices = repositories.Where(repository => repository.Id != repositoryId).ToList();
            MissingOnService = repositories.All(repository => repository.Id != repositoryId);
            if (measured is > 0 || MissingOnService || engine is null || operationTask is not null)
            {
                RepositorySize = measured;
                RepositorySizeEstimated = false;
                return;
            }

            requestedWith = sessionToken;
            var estimate = await engine.RepositorySizeAsync(Config);
            if (generation != sessionGeneration || Config.RepositoryId != repositoryId) return;
            RepositorySize = estimate;
            RepositorySizeEstimated = estimate is not null;
        }
        catch (Exception error)
        {
            if (generation == sessionGeneration)
            {
                Message(error, requestedWith);
            }
        }
    }
}
