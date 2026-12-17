using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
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

    public sealed record DeletingFromStorage : BackupDeletionState;

    public sealed record PcStillLinked(IReadOnlyList<RemoteRepository> OtherRepositories, string? Detail) : BackupDeletionState;

    public sealed record Failed(string Message) : BackupDeletionState;

    public sealed record Deleted : BackupDeletionState;

    public bool IsRunning => this is Starting or ConfirmingInBrowser or RemovingThisPc or DeletingFromStorage;
}

public sealed record Completion(string Title, string Message, StatusTint Tint);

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
    string ComputerName { get; }

    string Home { get; }

    string AppVersion { get; }

    bool AllowsServerSelection { get; }

    void Post(Action action);

    Task OpenAsync(Uri url);

    void ShowFailureNotification(FailureNotice notice);

    void WithdrawFailureNotifications();

    bool LaunchAtLogin { get; set; }

    Task<OwnerCheck> ConfirmOwnerAsync(string message);

    MachineState Machine();

    IDisposable KeepAwake();

    event Action? MachineChanged;
}

public sealed partial class AppModel : ObservableObject, IDisposable
{
    private readonly IBackupEngine? engine;
    private Task scheduleReport = Task.CompletedTask;
    private readonly IAccountService account;
    private readonly ConfigStore store;
    private readonly LocalFiles files;
    private readonly IPlatform platform;
    private readonly string? missingHelperText;
    private bool configNeedsMovingAside;
    private readonly bool pinnedToProduction;
    private int sessionGeneration;
    private int futoSessionGeneration;
    private string? sessionToken;
    private CancellationTokenSource? operation;
    private Task? operationTask;
    private bool shuttingDown;

    public AppModel(IBackupEngine? engine, IAccountService account, ConfigStore store, LocalFiles files, IPlatform platform, string? missingHelperText)
    {
        this.engine = engine;
        this.account = account;
        this.store = store;
        this.files = files;
        this.platform = platform;
        this.missingHelperText = missingHelperText;
        Machine = platform.Machine();
        platform.MachineChanged += () => platform.Post(Tick);
        var loaded = AppConfig.Defaults(platform.ComputerName, platform.Home);
        RunRecord? interruptedRun = null;
        try
        {
            loaded = store.Load(platform.ComputerName, platform.Home);
            loaded = loaded.AddingNewDefaultExcludes(platform.Home, out var added);
            if (!platform.AllowsServerSelection && !loaded.IsProductionServer)
            {
                loaded = loaded.SwitchingServer(AppConfig.ProductionServerUrl);
                pinnedToProduction = true;
                added = true;
            }

            if (loaded.ActiveRunStartedAt is { } interrupted)
            {
                interruptedRun = new RunRecord { StartedAt = interrupted, FinishedAt = interrupted, Status = BackupStatus.Incomplete };
                loaded = loaded with { ActiveRunStartedAt = null };
                var stopped = Enum.GetValues<BackupDestination>().Where(destination => loaded.RepositoryFor(destination) is not null).DefaultIfEmpty(BackupDestination.Futo);
                foreach (var destination in stopped)
                {
                    loaded = loaded.WithLastRun(destination, interruptedRun) with
                    {
                        Runs = RunHistory.Adding(loaded.Runs, new RunEntry(RunKind.Backup, BackupStatus.Incomplete, interrupted, interrupted, Destination: DestinationLabel(destination))),
                    };
                }

                added = true;
            }

            if (added)
            {
                store.Save(loaded);
            }
        }
        catch (Exception error)
        {
            ConfigLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotLoadSettings, error.Message);
            configNeedsMovingAside = true;
        }

        Config = loaded;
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

    [ObservableProperty] public partial DateTimeOffset? NextRun { get; private set; }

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

    [ObservableProperty] public partial BackupDestination SetupDestination { get; private set; }

    [ObservableProperty] public partial BackupDestination BrowseDestination { get; private set; }

    [ObservableProperty] public partial IReadOnlyDictionary<BackupDestination, BackupProgress> DestinationProgress { get; private set; } = new Dictionary<BackupDestination, BackupProgress>();

    [ObservableProperty] public partial IReadOnlyList<BackupDestination> WaitingDestinations { get; private set; } = [];

    public IReadOnlyList<BackupDestination> Destinations => Config.Destinations(HasSession);

    public bool HasDestinations => Destinations.Count > 0;

    public bool HasBothDestinations => Destinations.Count > 1;

    public bool IsOn(BackupDestination destination) => Config.IsOn(destination, HasSession);

    public BackupDestination SnapshotSource => IsOn(BrowseDestination) || !HasDestinations ? BrowseDestination : Destinations[0];

    public BackupDestination PrimaryDestination => IsOn(BackupDestination.Futo) || Config.S3 is null ? BackupDestination.Futo : BackupDestination.S3;

    public bool HasAccess(BackupDestination destination) => destination == BackupDestination.S3 ? Config.S3 is not null : HasSession;

    internal static BackupDestination? DestinationLabel(BackupDestination destination) => destination == BackupDestination.Futo ? null : destination;

    public string? MissingHelperText => missingHelperText;

    public string? StartupFailure => ConfigLoadFailure ?? SessionLoadFailure ?? missingHelperText;

    [ObservableProperty] public partial StartupReportState StartupReport { get; private set; }

    public string Home => platform.Home;

    public string AppVersion => platform.AppVersion;

    public bool AllowsServerSelection => platform.AllowsServerSelection;

    public bool HasStorageAccess => HasAccess(SetupDestination);

    public bool IsMissingRecoveryKey => SignedIn && IsRecoveringLostKey;

    public bool IsRecoveringLostKey => Config.HasAnyRepository && !HasMasterKey;

    public bool CanImportRecoveryKey => !Config.HasAnyRepository || !HasMasterKey;

    public bool NeedsOnboarding => Core.Onboarding.OnboardingConfig.NeedsOnboarding(Config);

    public bool CanBackUpNow => SignedIn && HasDestinations && Config.Folders.Count > 0 && Activity is null && operationTask is null && !IsResetting && !BackupDeletion.IsRunning && !IsMissingRecoveryKey && engine is not null && !shuttingDown;

    public bool CanCancelActivity => operationTask is not null && !IsCancelling && Activity?.IsCancellable() == true;

    public bool CanRestore => Activity is null && operationTask is null && SignedIn && HasDestinations && !IsResetting && !BackupDeletion.IsRunning && !IsMissingRecoveryKey && !shuttingDown;

    public string? RecoveryKeyChangeBlocker =>
        Config.KeptRepositoryFor(BackupDestination.Futo) is not null && !HasSession && Config.KeptRepositoryFor(BackupDestination.S3) is not null ? Text.SettingsChangeKeySignInFirst
        : Config.HasStoppedS3Backup ? Text.SettingsChangeKeyTurnOnS3First
        : null;

    public bool CanChangeRecoveryKey => engine is not null && SignedIn && HasDestinations && HasMasterKey && RecoveryKeyChangeBlocker is null && Activity is null && operationTask is null && !IsResetting && !BackupDeletion.IsRunning && !shuttingDown;

    private string BusyText => Activity switch
    {
        ActivityPhase.Restoring => Text.ErrorRestoreRunning,
        ActivityPhase.ChangingRecoveryKey => Text.ErrorKeyChangeRunning,
        null => Text.ErrorOperationRunning,
        _ => Text.ErrorBackupRunning,
    };

    public string ProtectedText => Snapshots is [{ TotalBytesProcessed: { } bytes }, ..] ? Format.Bytes(bytes) : "—";

    public StatusSummary Status => StatusSummary.For(new StatusInput(
        Activity, IsCancelling, Progress, Restore, Config.Folders, Config.CombinedLastRun(Destinations), Config.SchedulePaused, !HasDestinations && (SessionExpired || (SessionLoaded && !HasSession && Config.S3 is null)), IsMissingRecoveryKey, ProtectedText, MissingOnService: MissingOnService, MissingHelper: engine is null ? missingHelperText ?? Text.ErrorMissingHelper : null, NextRun: NextRun, FailedDestination: Config.LastRuns(Destinations)?.FailedWhileOthersSucceeded));

    public IReadOnlyList<UsbDevice> AttachedUsbDevices => Machine.UsbDevices;

    public string NextBackupText
    {
        get
        {
            if (Activity is not null) return Text.NextBackupRunningNow;
            if (Config.SchedulePaused) return Text.NextBackupPaused;
            if (WaitingFor.Count > 0) return BackupCondition.WaitingText(WaitingFor);
            if (NextRun is not { } next) return Text.ScheduleManual;
            return next <= DateTimeOffset.Now ? Text.NextBackupDueNow : Format.Relative(next);
        }
    }

    public async Task StartAsync()
    {
        if (pinnedToProduction)
        {
            try
            {
                account.Secrets.Delete(SecretKey.AccessToken);
            }
            catch (Exception)
            {
            }
        }

        string? storedToken;
        bool storedMasterKey;
        try
        {
            storedToken = configNeedsMovingAside || pinnedToProduction ? null : account.Secrets.Get(SecretKey.AccessToken);
            storedMasterKey = engine?.StoredMasterKey() is not null;
        }
        catch (Exception error)
        {
            var code = error is System.ComponentModel.Win32Exception windows ? windows.NativeErrorCode : error.HResult;
            SessionLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotUseCredentialManager, code);
            return;
        }

        SessionLoadFailure = null;
        sessionToken = storedToken;
        HasSession = sessionToken is not null;
        HasMasterKey = storedMasterKey;
        RefreshSignedIn();
        if (!SignedIn && (HasSession || Config.S3 is not null))
        {
            SetupDestination = HasSession ? BackupDestination.Futo : BackupDestination.S3;
            ContinueSetup();
        }
        else if (SignedIn && Config.S3 is not null && Config.S3Repository?.RepositoryId is null)
        {
            SetupDestination = BackupDestination.S3;
            ContinueSetup();
        }

        SessionLoaded = true;
        _ = RefreshAnnouncementsAsync();
        if (HasSession)
        {
            await RefreshAccountAsync();
        }

        if (SignedIn)
        {
            await FinishPendingKeyRotationAsync();
            await RefreshSnapshotsAsync();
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
        Machine = platform.Machine();
        RecomputeNextRun();
        RefreshAnnouncementsWhenDue();
        ReportSchedule();

        if (shuttingDown || engine is null || !Config.HasAnyRepository || Config.Folders.Count == 0 || operationTask is not null || Config.SchedulePaused)
        {
            ShowWaiting([]);
            return;
        }

        if (!HasDestinations || !SignedIn || IsMissingRecoveryKey)
        {
            ShowWaiting([]);
            BackupFailureReason? blocked = !HasDestinations ? (Config.RepositoryId is not null && !HasSession ? BackupFailureReason.SignedOut : null) : IsMissingRecoveryKey ? BackupFailureReason.MissingRecoveryKey : null;
            if (blocked is { } reason && Config.Schedule.IsDue(Config.ScheduleReference, DateTimeOffset.Now, TimeZoneInfo.Local))
            {
                AfterBackup(Config.RepositoryId is not null ? BackupDestination.Futo : BackupDestination.S3, new BackupRunOutcome.Failed(reason), true);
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

    private void RecordWaitingForConditions(bool waiting)
    {
        DateTimeOffset? since = waiting ? Config.WaitingForConditionsSince ?? DateTimeOffset.Now : null;
        if (Config.WaitingForConditionsSince == since) return;
        UpdateConfig(config => config with { WaitingForConditionsSince = since });
    }

    public void UpdateConfig(Func<AppConfig, AppConfig> change)
    {
        Config = change(Config);
        SaveConfig();
        OnPropertyChanged(nameof(Status));
    }

    private void SaveConfig()
    {
        try
        {
            if (configNeedsMovingAside)
            {
                if (store.MoveAside(DateTimeOffset.Now) is { } moved)
                {
                    ConfigLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorKeptUnreadableFile, ConfigLoadFailure, Path.GetFileName(moved));
                }

                configNeedsMovingAside = false;
            }

            store.Save(Config);
        }
        catch (Exception error)
        {
            LastError = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotSaveSettings, error.Message);
        }
    }

    private void RecomputeNextRun()
    {
        NextRun = Config.SchedulePaused ? null : Config.Schedule.NextRun(Config.ScheduleReference, DateTimeOffset.Now, TimeZoneInfo.Local);
        OnPropertyChanged(nameof(NextBackupText));
    }

    private string? Message(Exception error, BackupDestination destination = BackupDestination.Futo)
    {
        if (destination == BackupDestination.Futo && ErrorMessage.SignsOut(error))
        {
            ExpireSession();
        }

        return ErrorMessage.Text(error, DisplayName(destination));
    }

    private string DisplayName(BackupDestination destination) => destination == BackupDestination.S3 && Config.S3 is { } s3 ? s3.HostDisplayName : Config.ServerDisplayName;

    private (int Session, int Futo) FutoSession => (sessionGeneration, futoSessionGeneration);

    private void RefreshSignedIn() => SignedIn = Config.RecoveryKeyConfirmedAt is not null && HasDestinations;

    private void ExpireSession()
    {
        if (!HasSession) return;
        futoSessionGeneration++;
        SessionExpired = true;
        sessionToken = null;
        HasSession = false;
        ResetAnnouncements();
        try
        {
            account.Secrets.Delete(SecretKey.AccessToken);
        }
        catch (Exception)
        {
            LastError = Text.ErrorCouldNotRemoveSignIn;
        }
    }

    protected override void OnPropertyChanged(System.ComponentModel.PropertyChangedEventArgs e)
    {
        base.OnPropertyChanged(e);
        if (e.PropertyName is nameof(Activity) or nameof(Progress) or nameof(Restore) or nameof(IsCancelling) or nameof(Snapshots) or nameof(SignedIn) or nameof(HasSession) or nameof(SessionLoaded) or nameof(HasMasterKey) or nameof(SessionExpired) or nameof(MissingOnService) or nameof(NextRun) or nameof(Config))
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
        var log = new Telemetry().Log(summary, data ?? [], platform.AppVersion);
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
            await SubmitLogAsync(Config.ServerUrl, token, new Telemetry().Log("Bootstrap error", new Dictionary<string, object?> { ["error"] = failure, ["sentByUser"] = true }, platform.AppVersion));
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

    private async Task RefreshAccountAsync()
    {
        var generation = FutoSession;
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, sessionToken);
            var info = await client.MeAsync();
            if (generation != FutoSession) return;
            Account = info;
            SessionExpired = false;
        }
        catch (Exception error)
        {
            if (generation != FutoSession) return;
            if (Message(error) is { } text && !SessionExpired)
            {
                LastError = text;
            }
        }
    }

    public async Task RefreshStorageAsync()
    {
        if (!SignedIn) return;
        if (PrimaryDestination == BackupDestination.S3)
        {
            if (Config.S3Repository?.RepositoryId is { } s3RepositoryId)
            {
                await RefreshS3StorageAsync(s3RepositoryId);
            }

            return;
        }

        if (Config.RepositoryId is not { } repositoryId || sessionToken is null) return;
        var generation = FutoSession;
        try
        {
            var server = await account.ResolveAsync(Config.ServerUrl);
            AutomaticConnections = Core.Engine.BackupEngine.ResolvedConnections(Config with { UploadConnections = null }, server, Environment.ProcessorCount);
            var client = await account.ClientAsync(Config.ServerUrl, sessionToken);
            var repositories = await client.ListRepositoriesAsync();
            if (generation != FutoSession || Config.RepositoryId != repositoryId) return;
            ThisRepository = repositories.FirstOrDefault(repository => repository.Id == repositoryId);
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

            var estimate = await engine.RepositorySizeAsync(Config);
            if (generation != FutoSession || Config.RepositoryId != repositoryId) return;
            RepositorySize = estimate;
            RepositorySizeEstimated = estimate is not null;
        }
        catch (Exception error)
        {
            if (generation == FutoSession)
            {
                Message(error);
            }
        }
    }

    private async Task RefreshS3StorageAsync(string repositoryId)
    {
        if (engine is null) return;
        var generation = sessionGeneration;
        try
        {
            var s3 = Config.For(BackupDestination.S3);
            AutomaticConnections = Core.Engine.BackupEngine.ResolvedConnections(s3 with { UploadConnections = null }, null, Environment.ProcessorCount);
            MissingOnService = false;
            var repositories = await engine.RepositoriesAsync(s3);
            if (generation != sessionGeneration || Config.S3Repository?.RepositoryId != repositoryId) return;
            ThisRepository = repositories.FirstOrDefault(repository => repository.Id == repositoryId);
            OtherDevices = repositories.Where(repository => repository.Id != repositoryId).ToList();
            if (operationTask is not null) return;
            var estimate = await engine.RepositorySizeAsync(s3);
            if (generation != sessionGeneration || Config.S3Repository?.RepositoryId != repositoryId) return;
            RepositorySize = estimate;
            RepositorySizeEstimated = estimate is not null;
        }
        catch (Exception error)
        {
            if (generation == sessionGeneration)
            {
                Message(error, BackupDestination.S3);
            }
        }
    }
}
