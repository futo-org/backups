using System.ComponentModel;
using System.Globalization;
using System.Security.Authentication;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Models;

public class AppModelTests
{
    private const string RepositoryId = "repo-1";

    private const string S3RepositoryId = "s3-repo";

    private sealed class Engine : IBackupEngine
    {
        public Func<CancellationToken, Task<RunRecord>> Backup { get; set; } = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete });

        public Func<Task<IReadOnlyList<string>>> Restore { get; set; } = () => Task.FromResult<IReadOnlyList<string>>([]);

        public Func<Task<KeyRotationOutcome>> ChangeKey { get; set; } = () => Task.FromResult(KeyRotationOutcome.Complete);

        public int KeyChanges { get; private set; }

        public bool IsRunning => false;

        public string MasterKey() => EngineFixture.MasterKey;

        public string? StoredKey { get; set; } = EngineFixture.MasterKey;

        public string? StoredMasterKey() => StoredKey;

        public void ImportMasterKey(string input) => throw new NotSupportedException();

        public int SetUps { get; private set; }

        public Func<Task<RepositorySetup>> SetUp { get; set; } =
            () => Task.FromException<RepositorySetup>(new HttpRequestException("server error", null, System.Net.HttpStatusCode.InternalServerError));

        public TaskCompletionSource KeyCheckStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource KeyCheckReleased { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        private bool checkingKey;

        public Task<RepositorySetup> SetUpRepositoryAsync(AppConfig config, bool offeringExisting, CancellationToken cancellation = default)
        {
            SetUps++;
            return SetUp();
        }

        public ISupportLogSink? Support { get; private set; }

        public Func<BackupDestination, CancellationToken, Task<RunRecord>>? BackupTo { get; set; }

        public Func<bool> SignedIntoFuto { get; set; } = () => true;

        public List<IReadOnlyList<BackupDestination>> BackedUpTo { get; } = [];

        public Action<BackupDestination, EngineActivity>? Activities { get; private set; }

        public async Task<BackupRun> BackupAsync(AppConfig config, Action<BackupDestination, EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default)
        {
            Support = support;
            Activities = onActivity;
            support?.Add("stdout", "backup", @"open C:\Users\test\Documents\taxes.pdf");
            var destinations = config.Destinations(SignedIntoFuto());
            BackedUpTo.Add(destinations);
            if (destinations.Count == 0) throw new EngineException(EngineError.NoRepository);
            var runs = await Task.WhenAll(destinations.Select(async destination => new DestinationRun(destination, await (BackupTo?.Invoke(destination, cancellation) ?? Backup(cancellation)))));
            return new BackupRun(runs);
        }

        public IReadOnlyList<Snapshot> SnapshotList { get; set; } = [];

        public Func<AppConfig, Task<IReadOnlyList<Snapshot>>>? SnapshotsFor { get; set; }

        public Task<IReadOnlyList<Snapshot>> SnapshotsAsync(AppConfig config, CancellationToken cancellation = default)
        {
            SnapshotRepositories.Add(config.RepositoryId);
            return SnapshotsFor?.Invoke(config) ?? Task.FromResult(SnapshotList);
        }

        public Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(AppConfig config, string snapshotId, string path, CancellationToken cancellation = default) => throw new NotSupportedException();

        public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<RestoreItem> items, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) => Restoring(support);

        public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<SnapshotEntry> selection, string target, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) => Restoring(support);

        private Task<IReadOnlyList<string>> Restoring(ISupportLogSink? support)
        {
            Support = support;
            support?.Add("stdout", "restore", @"restored C:\Users\test\Documents\taxes.pdf");
            return Restore();
        }

        public Task<IReadOnlyList<RemoteRepository>> WindowsRepositoriesAsync(AppConfig config, CancellationToken cancellation = default) => throw new NotSupportedException();

        public Task<IReadOnlyList<RemoteRepository>> OtherRepositoriesAsync(AppConfig config, CancellationToken cancellation = default) => throw new NotSupportedException();

        public IReadOnlyList<RemoteRepository> StoredRepositories { get; set; } = [new RemoteRepository(RepositoryId, "test-pc", false, ConnectionType: "windows")];

        public Task<IReadOnlyList<RemoteRepository>> RepositoriesAsync(AppConfig config, CancellationToken cancellation = default) => Task.FromResult(StoredRepositories);

        public List<(S3Storage Storage, string Secret)> S3Checks { get; } = [];

        public Func<Task> CheckS3 { get; set; } = () => Task.CompletedTask;

        public Task CheckS3Async(S3Storage storage, string secretAccessKey, CancellationToken cancellation = default)
        {
            S3Checks.Add((storage, secretAccessKey));
            return CheckS3();
        }

        public List<string?> S3Deletions { get; } = [];

        public List<string?> SnapshotRepositories { get; } = [];

        public Task DeleteS3RepositoryAsync(AppConfig config, CancellationToken cancellation = default)
        {
            S3Deletions.Add(config.RepositoryId);
            return Task.CompletedTask;
        }

        public Task<RemoteRepository> RenameS3RepositoryAsync(AppConfig config, string name, CancellationToken cancellation = default) =>
            Task.FromResult(new RemoteRepository(config.RepositoryId!, name, false, ConnectionType: "windows"));

        public Func<string, string, bool>? KeyOpens { get; set; }

        public TaskCompletionSource KeyChecksDone { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Func<string, CancellationToken, Task<ExistingBackupUnlock>>? Unlock { get; set; }

        public Task<ExistingBackupUnlock> UnlockExistingRepositoryAsync(string repositoryId, string key, bool isStored, AppConfig config, CancellationToken cancellation = default)
        {
            if (Unlock is { } unlock) return unlock(key, cancellation);
            if (KeyOpens is { } opens) return Task.FromResult(opens(repositoryId, key) ? ExistingBackupUnlock.Unlocked : ExistingBackupUnlock.WrongKey);
            return checkingKey ? throw new EngineException(EngineError.Busy) : Task.FromResult(ExistingBackupUnlock.Unlocked);
        }

        public async Task CheckKeyAsync(string key, IReadOnlyList<string> repositoryIds, AppConfig config, Action<string, StoredKeyCheck> onCheck, CancellationToken cancellation = default)
        {
            if (KeyOpens is { } opens)
            {
                foreach (var id in repositoryIds)
                {
                    onCheck(id, opens(id, key) ? StoredKeyCheck.Opens : StoredKeyCheck.DoesNotOpen);
                }

                if (key != EngineFixture.MasterKey)
                {
                    KeyChecksDone.TrySetResult();
                }

                return;
            }

            checkingKey = true;
            KeyCheckStarted.TrySetResult();
            try
            {
                await Task.Delay(Timeout.Infinite, cancellation);
            }
            catch (OperationCanceledException)
            {
            }

            await KeyCheckReleased.Task;
            checkingKey = false;
        }

        public Task<KeyRotationOutcome> ChangeMasterKeyAsync(string input, AppConfig config, CancellationToken cancellation = default)
        {
            KeyChanges++;
            return ChangeKey();
        }

        public Task<bool> FinishPendingKeyRotationAsync(AppConfig config, CancellationToken cancellation = default) => Task.FromResult(false);

        public long? LocalSize { get; set; }

        public Task<long?> RepositorySizeAsync(AppConfig config, CancellationToken cancellation = default) => Task.FromResult(LocalSize);

        public Task UpdateThrottleAsync(Throttle throttle) => Task.CompletedTask;

        public List<AppConfig> ScheduleReports { get; } = [];

        public TaskCompletionSource? HoldScheduleReports { get; set; }

        public async Task ReportScheduleAsync(AppConfig config, TimeZoneInfo zone, CancellationToken cancellation = default)
        {
            ScheduleReports.Add(config);
            if (HoldScheduleReports is { } hold) await hold.Task;
        }
    }

    private sealed class RefusingDeleteStore(ISecretStore inner) : ISecretStore
    {
        public string? Get(SecretKey key) => inner.Get(key);

        public void Set(SecretKey key, string value) => inner.Set(key, value);

        public void Delete(SecretKey key) => throw new Win32Exception(5);
    }

    private sealed class FailingReadStore(ISecretStore inner) : ISecretStore
    {
        public bool Fails { get; set; } = true;

        public string? Get(SecretKey key) => Fails ? throw new Win32Exception(1312) : inner.Get(key);

        public void Set(SecretKey key, string value) => inner.Set(key, value);

        public void Delete(SecretKey key) => inner.Delete(key);
    }

    private sealed class Account(ISecretStore secrets) : IAccountService, IAccountApi
    {
        public Func<Task<IReadOnlyList<RemoteRepository>>> Repositories { get; set; } =
            () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(RepositoryId, "test-pc", false, "connection-1")]);

        public ISecretStore Secrets { get; } = secrets;

        public Task<ServerInfo> ResolveAsync(Uri server, CancellationToken cancellation = default) => Task.FromResult(new ServerInfo(new Uri("https://api.example/")));

        public Task<DeviceAuthorization> StartDeviceAuthorizationAsync(Uri server, CancellationToken cancellation = default) =>
            Task.FromResult(new DeviceAuthorization("device", "BXKR-TQLM", "https://futo.cloud/device", null, 900, 5));

        public Task<string> WaitForTokenAsync(Uri server, DeviceAuthorization authorization, string connectionName, CancellationToken cancellation = default) => Task.FromResult("token");

        public Task OpenBrowserAsync(Uri url) => Task.CompletedTask;

        public Func<Task<AuthInfo>> Me { get; set; } = () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1"));

        public Task<AuthInfo> MeAsync(CancellationToken cancellation = default) => Me();

        public Func<Task> Logout { get; set; } = () => Task.CompletedTask;

        public Task LogoutAsync(CancellationToken cancellation = default) => Logout();

        public Task<IReadOnlyList<RemoteRepository>> ListRepositoriesAsync(CancellationToken cancellation = default) => Repositories();

        public List<(string Action, string RepositoryId)> Tickets { get; } = [];

        public List<(string? Name, bool? Worm)> Updates { get; } = [];

        public Func<RemoteRepository, Task<RemoteRepository>> UpdateReply { get; set; } = Task.FromResult;

        public Task<RemoteRepository> UpdateRepositoryAsync(string repositoryId, string? name = null, bool? worm = null, CancellationToken cancellation = default)
        {
            Updates.Add((name, worm));
            return UpdateReply(new RemoteRepository(repositoryId, name ?? "test-pc", worm ?? false, "connection-1"));
        }

        public Task<Uri> CreateTicketAsync(string action, string repositoryId, CancellationToken cancellation = default)
        {
            Tickets.Add((action, repositoryId));
            return Task.FromResult(new Uri("https://futo.cloud/ticket"));
        }

        public Func<Task> DeleteConnection { get; set; } = () => Task.FromException(new NotSupportedException());

        public Task DeleteConnectionAsync(string id, CancellationToken cancellation = default) => DeleteConnection();

        public List<string> SupportBatches { get; } = [];

        public Func<Task<int>> BatchReply { get; set; } = () => Task.FromResult(200);

        public TaskCompletionSource FinalBatchSent { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task<SupportSession> CreateSupportSessionAsync(string jobId, string jobName, bool includesPaths, string clientVersion, CancellationToken cancellation = default) =>
            Task.FromResult(new SupportSession("session-1", "stream-token", "https://logs.example/batches", DateTimeOffset.Now.AddHours(1)));

        public Task<SupportSession> RefreshSupportSessionAsync(string sessionId, CancellationToken cancellation = default) => CreateSupportSessionAsync(sessionId, "backup", false, "0", cancellation);

        public Task<int> SendSupportBatchAsync(Uri url, string token, byte[] gzippedLines, int sequence, int droppedLines, bool final, CancellationToken cancellation = default)
        {
            using var input = new System.IO.Compression.GZipStream(new MemoryStream(gzippedLines), System.IO.Compression.CompressionMode.Decompress);
            using var reader = new StreamReader(input);
            SupportBatches.Add(reader.ReadToEnd());
            if (final)
            {
                FinalBatchSent.TrySetResult();
            }

            return BatchReply();
        }

        public List<StructuredLog> Logs { get; } = [];

        public bool FailsLogs { get; set; }

        public Task SubmitStructuredLogAsync(StructuredLog log, CancellationToken cancellation = default)
        {
            if (FailsLogs) return Task.FromException(new HttpRequestException("offline"));
            Logs.Add(log);
            return Task.CompletedTask;
        }

        public List<string?> AnnouncementTokens { get; } = [];

        public List<Uri> AnnouncementServers { get; } = [];

        public Func<string?, Task<IReadOnlyList<Announcement>>> AnnouncementsFor { get; set; } = _ => Task.FromResult<IReadOnlyList<Announcement>>([]);

        private string? token;

        private Uri? server;

        public Task<IAccountApi> ClientAsync(Uri server, string? token, CancellationToken cancellation = default)
        {
            this.token = token;
            this.server = server;
            return Task.FromResult<IAccountApi>(this);
        }

        public Task<IReadOnlyList<Announcement>> ListAnnouncementsAsync(CancellationToken cancellation = default)
        {
            AnnouncementTokens.Add(token);
            if (server is not null)
            {
                AnnouncementServers.Add(server);
            }

            return AnnouncementsFor(token);
        }
    }

    private sealed class Platform : IPlatform
    {
        public OwnerCheck Owner { get; set; } = OwnerCheck.Confirmed;

        public string ComputerName => "test-pc";

        public string Home => @"C:\Users\test";

        public string AppVersion => "0.0.0";

        public bool AllowsServerSelection { get; set; } = true;

        public bool LaunchAtLogin { get; set; }

        public void Post(Action action) => action();

        public Task OpenAsync(Uri url) => Task.CompletedTask;

        public List<FailureNotice> Notices { get; } = [];

        public void ShowFailureNotification(FailureNotice notice) => Notices.Add(notice);

        public void WithdrawFailureNotifications()
        {
        }

        public int OwnerChecks { get; private set; }

        public Task<OwnerCheck> ConfirmOwnerAsync(string reason)
        {
            OwnerChecks++;
            return Task.FromResult(Owner);
        }

        public MachineState MachineNow { get; set; } = new(true, true, true, []);

        public int AwakeHolds { get; private set; }

        public int Probes { get; private set; }

        public MachineState Machine()
        {
            Probes++;
            return MachineNow;
        }

        public IDisposable KeepAwake()
        {
            AwakeHolds++;
            return new Hold(this);
        }

        public event Action? MachineChanged;

        public void ChangeMachine(MachineState machine)
        {
            MachineNow = machine;
            MachineChanged?.Invoke();
        }

        private sealed class Hold(Platform owner) : IDisposable
        {
            public void Dispose() => owner.AwakeHolds--;
        }
    }

    private sealed class World
    {
        private readonly string directory = Directory.CreateTempSubdirectory("futo-app-").FullName;

        public Engine Engine { get; } = new();

        public Account Account { get; }

        public Platform Platform { get; } = new();

        public World(Func<ISecretStore, ISecretStore>? wrapSecrets = null, Uri? server = null, bool withRepository = true, S3Storage? s3 = null, bool signedIn = true, bool both = false)
        {
            var stored = new Dictionary<SecretKey, string> { [SecretKey.MasterKey] = EngineFixture.MasterKey };
            if (signedIn)
            {
                stored[SecretKey.AccessToken] = "token";
            }

            if (s3 is not null)
            {
                stored[SecretKey.S3SecretAccessKey] = "secret";
            }

            ISecretStore secrets = new InMemorySecretStore(stored);
            Account = new Account(wrapSecrets?.Invoke(secrets) ?? secrets);
            Engine.SignedIntoFuto = () => secrets.Get(SecretKey.AccessToken) is not null;
            new ConfigStore(ConfigFile).Save(AppConfig.Defaults("test-pc", @"C:\Users\test") with
            {
                S3 = s3,
                S3Repository = s3 is null || !withRepository ? null : new DestinationState(both ? S3RepositoryId : RepositoryId),
                ServerUrl = server ?? AppConfig.ProductionServerUrl,
                RepositoryId = withRepository && (s3 is null || both) ? RepositoryId : null,
                Folders = [@"C:\Users\test\Documents"],
                RecoveryKeyConfirmedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
                TelemetryConsentedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
                OnboardingCompletedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
            });
        }

        public string ConfigFile => Path.Combine(directory, "config.json");

        public AppModel Model(string? missingHelper = null) => new(missingHelper is null ? Engine : null, Account, new ConfigStore(ConfigFile), new LocalFiles(ConfigFile, Path.Combine(directory, "Cache")), Platform, missingHelper);

        public async Task<AppModel> SignedInAsync()
        {
            var model = Model();
            await model.StartAsync();
            Assert.True(model.SignedIn);
            return model;
        }
    }

    private static readonly Snapshot Snapshot = new("snap-1", "snap-1", DateTimeOffset.Parse("2026-11-20T12:00:00Z", CultureInfo.InvariantCulture), [@"C:\Users\test\Documents"], "test-pc", [], null, null, null);

    [Fact]
    public async Task PausingOrSwitchingToManualReportsTheScheduleRightAway()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        model.SetSchedulePaused(true);
        Assert.True(world.Engine.ScheduleReports[^1].SchedulePaused);
        model.SetSchedule(Schedule.Manual);
        Assert.Equal(Schedule.Manual, world.Engine.ScheduleReports[^1].Schedule);
    }

    [Fact]
    public async Task ShuttingDownWaitsForThePendingScheduleReport()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        var hold = new TaskCompletionSource();
        world.Engine.HoldScheduleReports = hold;

        model.SetSchedulePaused(true);
        var shutdown = model.ShutDownAsync();
        Assert.False(shutdown.IsCompleted);
        hold.SetResult();
        await shutdown;

        Assert.True(world.Engine.ScheduleReports[^1].SchedulePaused);
    }

    [Fact]
    public async Task ABackupThatFailsAtOnceLeavesTheAppReadyForTheNextOne()
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromException<RunRecord>(new UnauthorizedAccessException("denied"));
        var model = await world.SignedInAsync();

        model.BackUpNow();

        Assert.Null(model.Activity);
        Assert.True(model.CanBackUpNow);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
    }

    [Fact]
    public async Task ARestoreThatFailsAtOnceLeavesTheAppReadyForTheNextOne()
    {
        var world = new World();
        world.Engine.Restore = () => Task.FromException<IReadOnlyList<string>>(new UnauthorizedAccessException("denied"));
        var model = await world.SignedInAsync();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.Null(model.Activity);
        Assert.True(model.CanRestore);
        Assert.True(model.CanBackUpNow);
    }

    [Fact]
    public async Task ARestoreIsRefusedWhileTheBackupIsBeingDeleted()
    {
        var world = new World();
        var restores = 0;
        world.Engine.Restore = () =>
        {
            restores++;
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        var model = await world.SignedInAsync();
        world.Account.Me = () => new TaskCompletionSource<AuthInfo>().Task;

        model.StartBackupDeletion(BackupDestination.Futo);
        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.False(model.CanRestore);
        Assert.Equal(0, restores);
        Assert.Equal("Another operation is running", model.LastError);
    }

    [Fact]
    public async Task ARestoreIsRefusedOnceTheSessionHasExpired()
    {
        var world = new World();
        var restores = 0;
        world.Engine.Restore = () =>
        {
            restores++;
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        model.BackUpNow();
        await Task.Yield();

        model.RestoreSnapshot(Snapshot, @"C:Users	estRestored");

        Assert.False(model.CanRestore);
        Assert.Equal(0, restores);
        Assert.Equal("Not signed in", model.LastError);
    }

    [Fact]
    public async Task BackingUpAndChangingTheRecoveryKeyAreUnavailableOnceTheSessionHasExpired()
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        model.BackUpNow();
        await Task.Yield();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.False(model.CanBackUpNow);
        Assert.False(model.CanChangeRecoveryKey);
        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Platform.OwnerChecks);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task TheRecoveryKeyCannotBeChangedWhileTheBackupIsBeingDeleted()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        world.Account.Me = () => new TaskCompletionSource<AuthInfo>().Task;

        model.StartBackupDeletion(BackupDestination.Futo);
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.False(model.CanChangeRecoveryKey);
        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task TheRecoveryKeyCannotBeChangedWhileThisPcIsBeingReset()
    {
        var world = new World();
        var signedOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () => signedOut.Task;
        var model = await world.SignedInAsync();

        var resetting = model.ResetThisPcAsync();
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());
        signedOut.SetResult();
        await resetting;

        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task SigningOutWhileARecoveryKeyIsCheckedLeavesNoKeyBehind()
    {
        var world = new World();
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var verified = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Unlock = async (key, cancellation) =>
        {
            await verified.Task;
            cancellation.ThrowIfCancellationRequested();
            world.Account.Secrets.Set(SecretKey.MasterKey, key);
            return ExistingBackupUnlock.Unlocked;
        };
        var model = await world.SignedInAsync();
        var importing = model.ImportRecoveryKeyAsync(EngineFixture.MasterKey);

        model.Logout();
        verified.SetResult();
        await importing;

        Assert.Null(world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task SigningOutDuringABackupDoesNotReportAnInterruptedBackupOnTheNextLaunch()
    {
        var world = new World();
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        model.Logout();

        Assert.Null(new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test").ActiveRunStartedAt);
        Assert.NotEqual(BackupStatus.Incomplete, world.Model().Config.LastRun?.Status);
    }

    [Fact]
    public async Task AStorageReplyFromBeforeSignOutDoesNotOfferToReplaceTheBackup()
    {
        var world = new World();
        var reply = new TaskCompletionSource<IReadOnlyList<RemoteRepository>>();
        world.Account.Repositories = () => reply.Task;
        var model = await world.SignedInAsync();

        model.Logout();
        reply.SetResult([]);
        await Task.Yield();

        Assert.False(model.MissingOnService);
    }

    [Fact]
    public async Task ABackupMissingFromTheServiceIsOfferedForReplacement()
    {
        var world = new World();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.True(model.MissingOnService);
    }

    [Fact]
    public async Task SigningOutWhenWindowsRefusesToForgetTheSignInStillSignsOutAndSaysWhatToDo()
    {
        var world = new World(secrets => new RefusingDeleteStore(secrets));
        var model = await world.SignedInAsync();

        model.Logout();

        Assert.False(model.SignedIn);
        Assert.Contains("sign out again", model.LastError);
    }

    [Fact]
    public async Task AnExpiredSessionSignsOutEvenWhenWindowsRefusesToForgetTheSignIn()
    {
        var world = new World(secrets => new RefusingDeleteStore(secrets));
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();

        await model.StartAsync();

        Assert.False(model.HasSession);
        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Contains("sign out again", model.LastError);
    }

    [Fact]
    public async Task SigningOutShowsSignedOutInsteadOfTheLastBackup()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { LastRun = new RunRecord { StartedAt = DateTimeOffset.Now.AddHours(-1), FinishedAt = DateTimeOffset.Now.AddHours(-1), Status = BackupStatus.Complete } });

        model.Logout();

        Assert.Equal(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task StartingWithoutAStoredSignInShowsSignedOut()
    {
        var world = new World();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();

        await model.StartAsync();

        Assert.Equal(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task DecliningTheOwnerCheckLeavesTheKeyUnchanged()
    {
        var world = new World();
        world.Platform.Owner = OwnerCheck.Declined;
        var model = await world.SignedInAsync();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.IsType<KeyChange.Declined>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task WithoutAWayToConfirmTheOwnerTheKeyStaysHidden()
    {
        var world = new World();
        world.Platform.Owner = OwnerCheck.Unavailable;
        var model = await world.SignedInAsync();

        var key = await model.RevealRecoveryKeyAsync();
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.Null(key);
        Assert.Contains("cannot confirm your identity", model.LastError);
        Assert.Contains("cannot confirm your identity", Assert.IsType<KeyChange.Failed>(change).Message);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task AKeyChangeThatCouldNotRemoveTheOldKeySaysSo()
    {
        var world = new World();
        world.Engine.ChangeKey = () => Task.FromResult(KeyRotationOutcome.OldKeyRemovalPending);
        var model = await world.SignedInAsync();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.Equal(KeyRotationOutcome.OldKeyRemovalPending, Assert.IsType<KeyChange.Changed>(change).Outcome);
    }

    [Fact]
    public async Task PinningAReleaseBuildToProductionForgetsTheTestServerSignIn()
    {
        var world = new World(server: new Uri("http://localhost:3020/"));
        world.Platform.AllowsServerSelection = false;
        var model = world.Model();

        await model.StartAsync();

        Assert.Equal(AppConfig.ProductionServerUrl, model.Config.ServerUrl);
        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Fact]
    public void BackgroundUpdateChecksWaitForOnboardingAndTheUsersAgreement()
    {
        var model = new World().Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });

        model.SetAutomaticUpdateChecks(true);
        Assert.False(model.AllowsBackgroundUpdateChecks);

        model.FinishOnboarding([@"C:\Users\test\Documents"], RetentionPreset.Days30, backUpNow: false);
        Assert.True(model.AllowsBackgroundUpdateChecks);

        model.SetAutomaticUpdateChecks(false);
        Assert.False(model.AllowsBackgroundUpdateChecks);
    }

    [Fact]
    public async Task ACompletedBackupWithANoteShowsTheNote()
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete, Message = "Could not delete old snapshots: the backup is locked" });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.Equal("Could not delete old snapshots: the backup is locked", model.Completion?.Message);
    }

    [Fact]
    public async Task ACompletedBackupShowsItemsBackedUpNewItemsAndAmountProcessed()
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete, FilesProcessed = 12, BytesProcessed = 5000, FilesNew = 3, DataAdded = 1200 });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        var message = model.Completion?.Message ?? string.Empty;
        Assert.Contains("12 items", message);
        Assert.Contains("3 new files", message);
        Assert.Contains("5 KB", message);
        Assert.Contains("1 KB added", message);
    }

    [Fact]
    public async Task SigningInAndOutTellsObserversWhichActionsAreAvailable()
    {
        var world = new World();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        await model.StartAsync();
        var raised = new List<string?>();
        model.PropertyChanged += (_, args) => raised.Add(args.PropertyName);

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.True(model.SignedIn);
        Assert.Contains(nameof(AppModel.CanBackUpNow), raised);
        Assert.Contains(nameof(AppModel.CanRestore), raised);
        Assert.Contains(nameof(AppModel.CanChangeRecoveryKey), raised);
        Assert.True(model.CanBackUpNow);
        Assert.True(model.CanRestore);
        Assert.True(model.CanChangeRecoveryKey);

        raised.Clear();
        model.Logout();

        Assert.Contains(nameof(AppModel.CanBackUpNow), raised);
        Assert.Contains(nameof(AppModel.CanRestore), raised);
        Assert.Contains(nameof(AppModel.CanChangeRecoveryKey), raised);
        Assert.False(model.CanBackUpNow);
        Assert.False(model.CanRestore);
        Assert.False(model.CanChangeRecoveryKey);
    }

    [Fact]
    public async Task ResettingThisPcWhileARecoveryKeyIsCheckedLeavesNoKeyBehind()
    {
        var world = new World();
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var verified = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Unlock = async (key, _) =>
        {
            await verified.Task;
            world.Account.Secrets.Set(SecretKey.MasterKey, key);
            return ExistingBackupUnlock.Unlocked;
        };
        var model = await world.SignedInAsync();
        var importing = model.ImportRecoveryKeyAsync(EngineFixture.MasterKey);

        var resetting = model.ResetThisPcAsync();
        Assert.False(resetting.IsCompleted);
        verified.SetResult();
        await resetting;

        Assert.Null(await importing);
        Assert.Null(world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task TryingAgainAfterAFailedSetupKeepsTheSignIn()
    {
        var world = new World(withRepository: false);
        var model = world.Model();
        await model.StartAsync();
        await Task.Yield();
        Assert.IsType<LoginState.Failed>(model.Login);

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.Equal(2, world.Engine.SetUps);
        Assert.True(model.HasSession);
    }

    [Fact]
    public async Task ChoosingABackupTwiceWhileTheKeyIsCheckedDoesNotReportBusy()
    {
        var world = new World(withRepository: false);
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        var model = world.Model();
        await model.StartAsync();
        await world.Engine.KeyCheckStarted.Task;

        var first = model.ChooseRepositoryAsync(repository, [repository]);
        var second = model.ChooseRepositoryAsync(repository, [repository]);
        world.Engine.KeyCheckReleased.SetResult();

        Assert.Null(await first);
        Assert.Null(await second);
    }

    [Fact]
    public async Task RemovingTheLastFolderIsRefusedWithAMessage()
    {
        var model = await new World().SignedInAsync();

        model.RemoveFolder(@"C:\Users\test\Documents");

        Assert.Equal([@"C:\Users\test\Documents"], model.Config.Folders);
        Assert.Equal("Add another folder to back up before you remove this one.", model.LastError);
    }

    [Fact]
    public async Task ARestoreRefusedDuringABackupSaysABackupIsRunning()
    {
        var world = new World();
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.Equal("A backup is running. Wait for it to finish, then try again.", model.LastError);
        model.Cancel();
    }

    [Fact]
    public async Task AScheduledBackupWaitsForItsConditionsAndRunsWhenTheyAreMet()
    {
        var world = new World();
        world.Platform.MachineNow = new MachineState(false, true, true, []);
        var started = 0;
        world.Engine.Backup = _ =>
        {
            started++;
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true }, ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });

        model.Tick();

        Assert.Equal(0, started);
        Assert.Equal("Waiting for power", model.NextBackupText);
        Assert.NotNull(model.Config.WaitingForConditionsSince);

        world.Platform.ChangeMachine(new MachineState(true, true, true, []));

        Assert.Equal(1, started);
        Assert.Null(model.Config.WaitingForConditionsSince);
        Assert.Empty(model.WaitingFor);
    }

    [Fact]
    public async Task ChangingASettingDoesNotProbeTheMachine()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        model.PropertyChanged += (_, _) => _ = model.AttachedUsbDevices;
        var probes = world.Platform.Probes;

        model.UpdateConfig(config => config with { SchedulePaused = true });

        Assert.Equal(probes, world.Platform.Probes);
    }

    [Fact]
    public async Task AMachineChangeShowsTheAttachedUsbDevices()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        var dock = new UsbDevice(0x17EF, 0x3082, "Dock");

        world.Platform.ChangeMachine(new MachineState(true, true, true, [dock]));

        Assert.Equal([dock], model.AttachedUsbDevices);
    }

    [Fact]
    public async Task AMachineEventThatChangesNothingRaisesNoChange()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        world.Platform.ChangeMachine(new MachineState(true, true, true, [new UsbDevice(0x17EF, 0x3082, "Dock")]));
        var changed = new List<string?>();
        model.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        world.Platform.ChangeMachine(new MachineState(true, true, true, [new UsbDevice(0x17EF, 0x3082, "Dock")]));

        Assert.DoesNotContain(nameof(AppModel.AttachedUsbDevices), changed);
    }

    [Fact]
    public async Task BackUpNowDoesNotWaitForConditions()
    {
        var world = new World();
        world.Platform.MachineNow = new MachineState(false, false, false, []);
        var started = 0;
        world.Engine.Backup = _ =>
        {
            started++;
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true, Ethernet = true } });

        model.BackUpNow();

        Assert.Equal(1, started);
    }

    [Theory]
    [InlineData(null, 1)]
    [InlineData(false, 0)]
    public async Task ABackupKeepsThePcAwakeUnlessTurnedOff(bool? keepAwake, int heldDuringBackup)
    {
        var world = new World();
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { KeepAwake = keepAwake });

        model.BackUpNow();
        var held = world.Platform.AwakeHolds;
        finish.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Task.Yield();

        Assert.Null(model.Activity);

        Assert.Equal(heldDuringBackup, held);
        Assert.Equal(0, world.Platform.AwakeHolds);
    }

    [Fact]
    public async Task AScheduledBackupBlockedByAMissingKeyNotifiesOnceWithItsCause()
    {
        var world = new World();
        world.Engine.StoredKey = null;
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });
        Assert.True(model.IsMissingRecoveryKey);

        model.Tick();
        model.Tick();

        var notice = Assert.Single(world.Platform.Notices);
        Assert.Equal(FailureNotice.For(BackupFailureReason.MissingRecoveryKey, "futo.cloud", null, DateTimeOffset.Now).Body, notice.Body);
    }

    [Fact]
    public async Task ResticRejectingTheTokenSignsOutWhenTheServerRejectsTheSessionToo()
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));

        model.BackUpNow();
        await Task.Yield();

        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task ResticRejectingTheTokenKeepsTheSessionWhenTheServerStillAcceptsIt()
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.False(model.SessionExpired);
    }

    [Fact]
    public async Task SigningInWhenThisPcsBackupIsGoneShowsItAsMissingInsteadOfForgettingIt()
    {
        var world = new World();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var model = world.Model();
        await model.StartAsync();

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.True(model.MissingOnService);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal("This PC's backup is missing", model.Status.Title);
    }

    [Fact]
    public async Task ChangingTheScheduleWaitsForItsNextSlotInsteadOfBackingUpAtOnce()
    {
        var world = new World();
        var started = 0;
        world.Engine.Backup = _ =>
        {
            started++;
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        var model = await world.SignedInAsync();
        var lastStart = DateTimeOffset.Now.AddHours(-2);
        model.UpdateConfig(config => config with { Schedule = Schedule.Manual, LastRun = new RunRecord { StartedAt = lastStart, FinishedAt = lastStart.AddMinutes(5), Status = BackupStatus.Complete } });

        model.SetSchedule(Schedule.Hourly);
        model.Tick();

        Assert.Equal(0, started);
        Assert.True(model.NextRun > DateTimeOffset.Now);
    }

    [Theory]
    [InlineData(BackupStatus.Failed, "Last backup failed", StatusTint.Critical)]
    [InlineData(BackupStatus.Cancelled, "Backup cancelled", StatusTint.Neutral)]
    [InlineData(BackupStatus.Complete, "Backup complete", StatusTint.Success)]
    public async Task EveryBackupResultHasItsOwnMessage(BackupStatus status, string title, StatusTint tint)
    {
        var world = new World();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = status, Message = status == BackupStatus.Failed ? "Disk full" : null });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.Equal(title, model.Completion?.Title);
        Assert.Equal(tint, model.Completion?.Tint);
    }

    [Fact]
    public void ABackupInterruptedByClosingTheAppIsReportedAtTheNextStart()
    {
        var world = new World();
        var config = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test");
        new ConfigStore(world.ConfigFile).Save(config with { ActiveRunStartedAt = DateTimeOffset.Now.AddHours(-1) });

        var model = world.Model();

        Assert.Equal("Backup interrupted", model.Completion?.Title);
    }

    [Fact]
    public async Task AStartupFailureIsSentToFutoOnlyWhenTheUserAsks()
    {
        var world = new World();
        var model = world.Model("restic.exe is missing from FUTO Backups.");
        await model.StartAsync();
        Assert.DoesNotContain(world.Account.Logs, log => log.Summary == "Bootstrap error");

        await model.SendStartupReportAsync();

        Assert.Equal(StartupReportState.Sent, model.StartupReport);
        var sent = Assert.Single(world.Account.Logs, log => log.Summary == "Bootstrap error");
        Assert.Equal(true, sent.Data["sentByUser"]);
    }

    [Fact]
    public async Task AStartupReportThatCannotBeSentSaysSo()
    {
        var world = new World();
        world.Account.FailsLogs = true;
        var model = world.Model("restic.exe is missing from FUTO Backups.");
        await model.StartAsync();

        await model.SendStartupReportAsync();

        Assert.Equal(StartupReportState.Failed, model.StartupReport);
    }

    [Fact]
    public async Task AStartupReportNeedsASignedInAccount()
    {
        var world = new World();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model("restic.exe is missing from FUTO Backups.");
        await model.StartAsync();

        await model.SendStartupReportAsync();

        Assert.Equal(StartupReportState.NeedsSignIn, model.StartupReport);
    }

    [Fact]
    public async Task AStartWhereWindowsCannotReadTheSignInShowsTheFailureAndCanBeTriedAgain()
    {
        var world = new World(secrets => new FailingReadStore(secrets));
        var store = (FailingReadStore)world.Account.Secrets;
        var model = world.Model();

        await model.StartAsync();

        Assert.False(model.SessionLoaded);
        Assert.Equal("FUTO Backups could not use Credential Manager (error 1312).", model.StartupFailure);

        store.Fails = false;
        await model.StartAsync();

        Assert.True(model.SignedIn);
        Assert.Null(model.StartupFailure);
    }

    [Fact]
    public async Task QuittingDuringARecoveryKeyChangeWaitsForTheChangeToFinish()
    {
        var world = new World();
        var rotation = new TaskCompletionSource<KeyRotationOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.ChangeKey = () => rotation.Task;
        var model = await world.SignedInAsync();
        var change = model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        var shutdown = model.ShutDownAsync();
        Assert.False(shutdown.IsCompleted);
        rotation.SetResult(KeyRotationOutcome.Complete);
        await shutdown;

        Assert.IsType<KeyChange.Changed>(await change);
    }

    [Fact]
    public async Task QuittingDuringABackupCancelsItAndRecordsTheRunBeforeFinishing()
    {
        var world = new World();
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        await model.ShutDownAsync();

        Assert.Equal(BackupStatus.Cancelled, model.Config.LastRun?.Status);
        Assert.Null(new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test").ActiveRunStartedAt);
    }

    [Fact]
    public async Task NoBackupStartsOnceQuittingHasBegun()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        await model.ShutDownAsync();
        model.BackUpNow();

        Assert.Null(model.Activity);
        Assert.False(model.CanBackUpNow);
    }

    [Fact]
    public async Task AWrongKeyIsCheckedAgainstEveryListedBackup()
    {
        var typed = RepositoryKeys.GenerateMasterKey();
        var desktop = new RemoteRepository("repo-a", "test-pc", false, "connection-1");
        var laptop = new RemoteRepository("repo-b", "laptop", false, "connection-1");
        var world = new World(withRepository: false);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([desktop, laptop], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (id, key) => key == typed && id == laptop.Id;
        var model = world.Model();
        await model.StartAsync();
        model.ShowRecoveryKeyStep(new RecoveryKeyStep.RepositoryKey(desktop, [desktop, laptop], false));

        var error = await model.EnterRepositoryKeyAsync(typed, desktop);
        await world.Engine.KeyChecksDone.Task;

        Assert.Equal("That key does not open test-pc.", error);
        Assert.Equal(StoredKeyCheck.DoesNotOpen, model.EnteredKeyChecks[desktop.Id]);
        Assert.Equal(StoredKeyCheck.Opens, model.EnteredKeyChecks[laptop.Id]);
        Assert.Null(model.Config.RepositoryId);
    }

    [Fact]
    public async Task ReconnectingToABackupBringsBackTheFoldersItBackedUp()
    {
        var kept = Directory.CreateTempSubdirectory("futo-kept-").FullName;
        var gone = Path.Combine(Path.GetTempPath(), "futo-gone-" + Guid.NewGuid());
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        var world = new World(withRepository: false);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, _) => true;
        world.Engine.SnapshotList = [new Snapshot("s1", "s1", DateTimeOffset.Now, [kept, gone], "test-pc", [], null, null, null)];
        var model = world.Model();
        await model.StartAsync();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });

        Assert.Null(await model.ChooseRepositoryAsync(repository, [repository]));

        Assert.Equal(repository.Id, model.Config.RepositoryId);
        Assert.Equal<string>([kept], model.Config.Folders);
        Assert.False(model.NeedsOnboarding);
    }

    [Fact]
    public async Task WithoutAServerMeasurementTheStorageIsAnEstimateMadeOnThisPc()
    {
        var world = new World();
        world.Engine.LocalSize = 5_000_000_000;
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.Equal(5_000_000_000, model.RepositorySize);
        Assert.True(model.RepositorySizeEstimated);
    }

    [Fact]
    public async Task TheServerMeasurementIsShownWhenThereIsOne()
    {
        var world = new World();
        world.Engine.LocalSize = 5_000_000_000;
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(RepositoryId, "test-pc", false, "connection-1", SizeBytes: 7_000_000_000)]);
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.Equal(7_000_000_000, model.RepositorySize);
        Assert.False(model.RepositorySizeEstimated);
    }

    [Fact]
    public async Task AnEmptyBackupNameIsRejected()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Equal("Enter a backup name.", await model.RenameRepositoryAsync("   "));
        Assert.Empty(world.Account.Updates);
    }

    [Fact]
    public async Task RenamingSendsTheTrimmedNameToTheService()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Null(await model.RenameRepositoryAsync("  Study PC "));

        Assert.Equal(("Study PC", (bool?)null), Assert.Single(world.Account.Updates));
        Assert.Equal("Study PC", model.ThisRepository?.Name);
    }

    [Fact]
    public async Task WriteOnceIsTurnedOnDirectlyButTurningItOffGoesThroughTheBrowser()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Null(await model.EnableWriteOnceAsync());
        Assert.True(model.Config.IsWriteOnce);
        Assert.Equal((null, (bool?)true), Assert.Single(world.Account.Updates));

        Assert.Null(await model.DisableWriteOnceAsync());
        Assert.Equal(("repository.disable-worm", RepositoryId), Assert.Single(world.Account.Tickets));
        Assert.True(model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task AWriteOnceReplyFromBeforeSwitchingServerChangesNothing()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        var shown = model.ThisRepository;
        var reply = new TaskCompletionSource<RemoteRepository>();
        world.Account.UpdateReply = _ => reply.Task;

        var enabling = model.EnableWriteOnceAsync();
        model.SetServerUrl(new Uri("https://other.example/"));
        reply.SetResult(new RemoteRepository(RepositoryId, "test-pc", true, "connection-1"));

        Assert.Equal("Not signed in", await enabling);
        Assert.False(model.Config.IsWriteOnce);
        Assert.Same(shown, model.ThisRepository);
    }

    private static Task FinishedAsync(AppModel model)
    {
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.Completion) && model.Completion is not null)
            {
                finished.TrySetResult();
            }
        };
        return finished.Task;
    }

    [Fact]
    public async Task SupportModeRecordsTheRunLocallyWithFileNamesHiddenAndUsesUpOneRun()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        model.SetSupportMode(2, false, false);

        var finished = FinishedAsync(model);
        model.BackUpNow();
        await finished;

        var entry = model.Config.Runs![0];
        Assert.NotNull(entry.SupportLog);
        Assert.Null(entry.SupportCode);
        var log = await File.ReadAllTextAsync(entry.SupportLog, TestContext.Current.CancellationToken);
        Assert.Contains("<path:", log);
        Assert.DoesNotContain("taxes", log);
        Assert.Equal(1, model.Config.SupportModeRunsRemaining);
    }

    [Fact]
    public async Task SupportModeSendsTheRunToFutoAndGivesASupportCodeWhenTheUserAgrees()
    {
        var world = new World();
        world.Account.Me = StreamingAccount;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, true);

        var finished = FinishedAsync(model);
        model.BackUpNow();
        await finished;

        Assert.Equal("session-1", model.Config.Runs![0].SupportCode);
        Assert.Contains("taxes.pdf", string.Concat(world.Account.SupportBatches));
        Assert.Null(model.Config.SupportModeRunsRemaining);
    }

    [Fact]
    public async Task ARunningRestoreShowsWhenItStartedAndRecordsThatTime()
    {
        var world = new World();
        var finish = new TaskCompletionSource<IReadOnlyList<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Restore = () => finish.Task;
        var model = await world.SignedInAsync();
        var finished = new TaskCompletionSource();
        model.PropertyChanged += (_, _) =>
        {
            if (model.RestoreStartedAt is null && model.Config.Runs is [{ Kind: RunKind.Restore }, ..])
            {
                finished.TrySetResult();
            }
        };

        model.RestoreSnapshot(Snapshot, @"C:Users	estRestored");
        var started = model.RestoreStartedAt;
        finish.SetResult([]);
        await finished.Task.WaitAsync(TestContext.Current.CancellationToken);

        Assert.NotNull(started);
        Assert.Equal(started, model.Config.Runs![0].StartedAt);
    }

    [Fact]
    public async Task SupportModeRecordsARestoreWithoutUsingUpABackupRun()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, false, false);
        var recorded = new TaskCompletionSource();
        model.PropertyChanged += (_, _) =>
        {
            if (model.Config.Runs is [{ Kind: RunKind.Restore }, ..])
            {
                recorded.TrySetResult();
            }
        };

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        await recorded.Task;

        var entry = model.Config.Runs![0];
        Assert.NotNull(entry.SupportLog);
        Assert.Null(entry.SupportCode);
        var log = await File.ReadAllTextAsync(entry.SupportLog, TestContext.Current.CancellationToken);
        Assert.Contains("<path:", log);
        Assert.DoesNotContain("taxes", log);
        Assert.Equal(1, model.Config.SupportModeRunsRemaining);
    }

    private static Func<Task<AuthInfo>> StreamingAccount => () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1", new Dictionary<string, bool> { [AuthInfo.SupportLogStreaming] = true }));

    [Fact]
    public async Task ASupportLogThatCannotBeWrittenFailsTheBackupAndLeavesTheAppReady()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, false, false);
        await File.WriteAllTextAsync(Path.Combine(Path.GetDirectoryName(world.ConfigFile)!, "Support Logs"), string.Empty, TestContext.Current.CancellationToken);

        model.BackUpNow();

        Assert.Null(model.Activity);
        Assert.True(model.CanBackUpNow);
        Assert.Null(model.Config.ActiveRunStartedAt);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
    }

    [Fact]
    public async Task ABackupStaysRunningUntilItsSupportLogIsSent()
    {
        var world = new World();
        world.Account.Me = StreamingAccount;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, false);
        var reply = new TaskCompletionSource<int>();
        world.Account.BatchReply = () => reply.Task;

        model.BackUpNow();

        Assert.False(model.CanBackUpNow);
        Assert.False(model.CanRestore);
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.CanBackUpNow) && model.CanBackUpNow)
            {
                ready.TrySetResult();
            }
        };
        reply.SetResult(200);
        await ready.Task;

        Assert.Equal("session-1", model.Config.Runs![0].SupportCode);
    }

    [Fact]
    public async Task SigningOutDuringASupportModeBackupStillFinishesItsSupportLog()
    {
        var world = new World();
        world.Account.Me = StreamingAccount;
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, false);

        model.BackUpNow();
        model.Logout();
        finish.SetResult(new RunRecord { Status = BackupStatus.Cancelled });

        await world.Account.FinalBatchSent.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
    }
    private static Announcement Notice(string id, bool dismissable = true) =>
        new(id, $"Title {id}", "Body", AnnouncementSeverity.Info, dismissable, null, DateTimeOffset.Now.AddDays(1));

    private static Func<string?, Task<IReadOnlyList<Announcement>>> Returning(params Announcement[] announcements) =>
        _ => Task.FromResult<IReadOnlyList<Announcement>>(announcements);

    private static IEnumerable<string> Shown(AppModel model) => model.Announcements.Select(announcement => announcement.Id);

    [Fact]
    public async Task AnnouncementsLoadAtStartWithTheSession()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("a"));

        var model = await world.SignedInAsync();

        Assert.Equal(["a"], Shown(model));
        Assert.Equal(["token"], world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task AnnouncementsLoadWithoutASessionBeforeSigningIn()
    {
        var world = new World();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.AnnouncementsFor = Returning(Notice("everyone"));

        var model = world.Model();
        await model.StartAsync();

        Assert.Equal(["everyone"], Shown(model));
        Assert.Equal([null], world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task SigningOutAndInAgainReloadsTheAnnouncementsForTheSession()
    {
        var world = new World();
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        world.Account.AnnouncementsFor = token => Task.FromResult<IReadOnlyList<Announcement>>(token is null ? [Notice("everyone")] : [Notice("everyone"), Notice("targeted")]);
        var model = await world.SignedInAsync();

        model.Logout();
        var signedOut = Shown(model).ToList();
        await model.StartLoginAsync();

        Assert.Equal(["everyone"], signedOut);
        Assert.Equal(["everyone", "targeted"], Shown(model));
        Assert.Equal(["token", null, "token"], world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task ADismissedAnnouncementStaysHiddenAfterARestart()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("a"), Notice("b"));
        var model = await world.SignedInAsync();

        model.DismissAnnouncement("a");
        var restarted = await world.SignedInAsync();

        Assert.Equal(["b"], Shown(model));
        Assert.Equal(["b"], Shown(restarted));
        Assert.Equal(["a"], restarted.Config.DismissedAnnouncementIds);
    }

    [Fact]
    public async Task AnAnnouncementThatCannotBeDismissedStays()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("a", dismissable: false));
        var model = await world.SignedInAsync();

        model.DismissAnnouncement("a");

        Assert.Equal(["a"], Shown(model));
        Assert.Null(model.Config.DismissedAnnouncements);
    }

    [Fact]
    public async Task DismissalsOfAnnouncementsTheServerNoLongerReturnsAreForgotten()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("a"), Notice("b"));
        var model = await world.SignedInAsync();
        model.DismissAnnouncement("a");
        model.DismissAnnouncement("b");

        world.Account.AnnouncementsFor = Returning(Notice("b"));
        await model.RefreshAnnouncementsAsync();

        Assert.Empty(Shown(model));
        Assert.Equal(["b"], model.Config.DismissedAnnouncementIds);
        Assert.Equal(["b"], world.Model().Config.DismissedAnnouncementIds);
    }

    [Fact]
    public async Task AFailedAnnouncementRefreshKeepsTheLastAnnouncementsWithoutAnError()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("a"));
        var model = await world.SignedInAsync();

        world.Account.AnnouncementsFor = _ => Task.FromException<IReadOnlyList<Announcement>>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        await model.RefreshAnnouncementsAsync();

        Assert.Equal(["a"], Shown(model));
        Assert.Null(model.LastError);
        Assert.True(model.HasSession);
    }

    private static Task<IReadOnlyList<Announcement>> AnnouncementsUnavailable() =>
        Task.FromException<IReadOnlyList<Announcement>>(new HttpRequestException("offline"));

    [Fact]
    public async Task SigningOutHidesTheSessionsAnnouncementsEvenWhenTheSignedOutRefreshFails()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("targeted"));
        var model = await world.SignedInAsync();
        var signedIn = Shown(model).ToList();

        world.Account.AnnouncementsFor = _ => AnnouncementsUnavailable();
        model.Logout();

        Assert.Equal(["targeted"], signedIn);
        Assert.Empty(Shown(model));
        model.Tick();
        Assert.Empty(Shown(model));
    }

    [Fact]
    public async Task AnExpiredSessionHidesItsAnnouncementsEvenWhenTheSignedOutRefreshFails()
    {
        var world = new World();
        world.Account.AnnouncementsFor = token => token is null ? AnnouncementsUnavailable() : Task.FromResult<IReadOnlyList<Announcement>>([Notice("targeted")]);
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();

        await model.StartAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(["token", null], world.Account.AnnouncementTokens);
        Assert.Empty(Shown(model));
    }

    [Fact]
    public async Task SwitchingServerShowsTheNewServersAnnouncementsAndIgnoresALateReplyFromTheOldOne()
    {
        var world = new World();
        world.Account.AnnouncementsFor = Returning(Notice("old-targeted"));
        var model = await world.SignedInAsync();
        var oldServer = model.Config.ServerUrl;
        var newServer = new Uri("https://other.example/");
        var lateReply = new TaskCompletionSource<IReadOnlyList<Announcement>>();
        world.Account.AnnouncementsFor = _ => world.Account.AnnouncementServers[^1] == newServer ? Task.FromResult<IReadOnlyList<Announcement>>([Notice("new")]) : lateReply.Task;

        model.SetServerUrl(newServer);
        lateReply.SetResult([Notice("old")]);
        await Task.Yield();

        Assert.Equal([oldServer, oldServer, newServer], world.Account.AnnouncementServers);
        Assert.Equal(["new"], Shown(model));
        Assert.Equal(newServer, model.Config.ServerUrl);
    }

    [Fact]
    public async Task TheSchedulerTickWaitsBeforeFetchingAnnouncementsAgain()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        model.Tick();

        Assert.Single(world.Account.AnnouncementTokens);
    }
    private static S3StorageDraft Draft(S3Storage storage, string secret) => S3StorageDraft.From(storage) with { SecretAccessKey = secret };

    [Fact]
    public async Task WithS3StorageTheAppBacksUpWithoutSigningIn()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = world.Model();

        await model.StartAsync();
        model.BackUpNow();

        Assert.True(model.SignedIn);
        Assert.False(model.HasSession);
        Assert.NotEqual(Text.StatusSignedOut, model.Status.Title);
        Assert.Equal([BackupDestination.S3], world.Engine.BackedUpTo.Single());
        Assert.Equal(BackupStatus.Complete, model.Config.S3Repository?.LastRun?.Status);
        Assert.Null(model.Config.LastRun);
        Assert.Empty(world.Account.AnnouncementTokens.OfType<string>());
    }

    [Fact]
    public async Task ABackupGoesToBothDestinationsAndRecordsEachResult()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        world.Engine.BackupTo = (destination, _) => Task.FromResult(destination == BackupDestination.S3
            ? new RunRecord { Status = BackupStatus.Failed, Message = "The bucket does not exist. Check the bucket name." }
            : new RunRecord { Status = BackupStatus.Complete, FilesNew = 3 });
        var model = await world.SignedInAsync();

        model.BackUpNow();

        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], world.Engine.BackedUpTo.Single());
        Assert.Equal(BackupStatus.Complete, model.Config.LastRun?.Status);
        Assert.Equal(BackupStatus.Failed, model.Config.S3Repository?.LastRun?.Status);
        Assert.Equal("Backup to your own S3 storage failed", model.Status.Title);
        Assert.Equal(StatusTint.Critical, model.Completion?.Tint);
        Assert.Equal("Your own S3 storage: The bucket does not exist. Check the bucket name.", model.Completion?.Message);
    }

    [Fact]
    public async Task HistoryKeepsEachDestinationsRuns()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        world.Engine.SnapshotList = [Snapshot];
        var model = await world.SignedInAsync();

        model.BackUpNow();
        model.ChooseSnapshotSource(BackupDestination.S3);
        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        await Task.Yield();

        var runs = model.Config.Runs!;
        Assert.Equal([(RunKind.Restore, BackupDestination.S3), (RunKind.Backup, BackupDestination.Futo), (RunKind.Backup, BackupDestination.S3)], runs.Select(run => (run.Kind, run.Target)).OrderBy(run => run.Kind == RunKind.Backup).ThenBy(run => run.Target));
        Assert.Null(runs.Single(run => run is { Kind: RunKind.Backup, Target: BackupDestination.Futo }).Destination);
        Assert.Equal([RepositoryId, S3RepositoryId], world.Engine.SnapshotRepositories.Distinct());
    }

    [Fact]
    public async Task EachDestinationKeepsItsOwnFailureNotice()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        world.Engine.BackupTo = (destination, _) => Task.FromResult(new RunRecord { Status = destination == BackupDestination.S3 ? BackupStatus.Failed : BackupStatus.Complete });
        var model = await world.SignedInAsync();

        model.BackUpNow(true);

        Assert.Single(world.Platform.Notices);
        Assert.NotNull(model.Config.S3Repository?.FailureNotifiedAt);
        Assert.Null(model.Config.FailureNotifiedAt);
    }

    [Fact]
    public async Task UploadProgressIsShownForEachDestination()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var running = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => running.Task;
        var model = await world.SignedInAsync();
        model.BackUpNow();

        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.BackingUp(new BackupProgress(0.4, TotalBytes: 100, BytesDone: 40), new UploadSpeed(1000)));
        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.BackingUp(new BackupProgress(0.55), null));

        Assert.Equal(ActivityPhase.BackingUp, model.Activity);
        Assert.Equal(0.4, model.Progress?.PercentDone);
        Assert.NotNull(model.Speed);
        Assert.Equal([0.4, 0.55], model.DestinationProgress.OrderBy(pair => pair.Key).Select(pair => pair.Value.PercentDone));
        running.SetResult(new RunRecord { Status = BackupStatus.Complete });
    }

    [Fact]
    public async Task ADestinationThatFinishedStopsShowingWhileTheOtherStillBacksUp()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var running = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => running.Task;
        var model = await world.SignedInAsync();
        model.BackUpNow();

        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.BackingUp(new BackupProgress(0.3), new UploadSpeed(1000)));
        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.BackingUp(new BackupProgress(0.6), null));
        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.Done());

        Assert.Equal(ActivityPhase.BackingUp, model.Activity);
        Assert.Equal(0.6, model.Progress?.PercentDone);
        Assert.Null(model.Speed);
        Assert.Equal([BackupDestination.S3], model.DestinationProgress.Keys);

        running.SetResult(new RunRecord { Status = BackupStatus.Complete });
    }

    [Fact]
    public async Task ADestinationThatFinishedStopsShowingWhileTheOtherStillTidiesUp()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var running = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => running.Task;
        var model = await world.SignedInAsync();
        model.BackUpNow();

        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.BackingUp(new BackupProgress(0.3), null));
        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.BackingUp(new BackupProgress(0.6), null));
        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.Pruning());
        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.Done());

        Assert.Equal(ActivityPhase.Pruning, model.Activity);
        Assert.Null(model.Progress);
        Assert.Empty(model.DestinationProgress);
        running.SetResult(new RunRecord { Status = BackupStatus.Complete });
    }

    [Fact]
    public async Task OneAfterAnotherShowsTheCurrentDestinationAndWhichWaits()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var running = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => running.Task;
        var model = await world.SignedInAsync();
        model.BackUpNow();

        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.Waiting());
        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.Preparing());
        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.BackingUp(new BackupProgress(0.4), new UploadSpeed(1000)));

        Assert.Equal(ActivityPhase.BackingUp, model.Activity);
        Assert.Equal(0.4, model.Progress?.PercentDone);
        Assert.Equal([BackupDestination.S3], model.WaitingDestinations);
        Assert.Equal([BackupDestination.Futo], model.DestinationProgress.Keys);

        world.Engine.Activities!(BackupDestination.Futo, new EngineActivity.Pruning());
        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.Preparing());

        Assert.Equal(ActivityPhase.Preparing, model.Activity);
        Assert.Null(model.Progress);
        Assert.Null(model.Speed);
        Assert.Empty(model.WaitingDestinations);
        Assert.Empty(model.DestinationProgress);

        world.Engine.Activities!(BackupDestination.S3, new EngineActivity.BackingUp(new BackupProgress(0.1), null));

        Assert.Equal(0.1, model.Progress?.PercentDone);
        Assert.Equal([BackupDestination.S3], model.DestinationProgress.Keys);
        running.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Task.Yield();

        Assert.Empty(model.WaitingDestinations);
    }

    [Fact]
    public async Task TheBackupOrderIsSavedOnlyWhenItChanges()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();

        model.SetDestinationOrder(DestinationOrder.FutoFirst);

        Assert.Null(model.Config.DestinationOrder);

        model.SetDestinationOrder(DestinationOrder.Together);

        Assert.Equal(DestinationOrder.Together, model.Config.DestinationOrder);
    }

    [Fact]
    public async Task SigningOutKeepsS3BackupsRunning()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();

        model.Logout();
        model.BackUpNow();

        Assert.True(model.SignedIn);
        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal("secret", world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal([BackupDestination.S3], world.Engine.BackedUpTo.Single());
        Assert.Equal(BackupDestination.S3, model.SnapshotSource);
        Assert.NotEqual(Text.StatusSignedOut, model.Status.Title);
    }

    [Fact]
    public async Task RemovingS3KeepsFutoBackupsRunning()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();

        Assert.Null(model.RemoveS3Storage());
        model.BackUpNow();

        Assert.True(model.SignedIn);
        Assert.True(model.HasSession);
        Assert.Null(model.Config.S3);
        Assert.Null(world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
        Assert.Equal([BackupDestination.Futo], world.Engine.BackedUpTo.Single());
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
    }

    [Fact]
    public async Task StoppingFutoKeepsS3AndBackingUpThereAgainRestoresTheBackup()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();

        Assert.Null(model.StopBackingUpToFuto());

        Assert.True(model.HasSession);
        Assert.True(model.SignedIn);
        Assert.Null(model.Config.RepositoryId);
        Assert.Equal([BackupDestination.S3], model.Destinations);

        Assert.Null(model.BackUpToFuto());

        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], model.Destinations);
        Assert.Equal(0, world.Engine.SetUps);
    }

    [Fact]
    public async Task StoppingTheOnlyDestinationLeavesNothingToBackUp()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Null(model.StopBackingUpToFuto());

        Assert.False(model.SignedIn);
        Assert.False(model.CanBackUpNow);
        Assert.Empty(model.Destinations);
    }

    [Fact]
    public async Task AddingS3AfterFutoChecksItSetsUpThereAndRemembersIt()
    {
        var world = new World();
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(S3RepositoryId));
        var model = await world.SignedInAsync();

        var draft = Draft(EngineFixture.S3Storage, "entered");

        Assert.Null(await model.CheckS3StorageAsync(draft));
        Assert.Null(model.Config.S3);
        Assert.Null(model.UseS3Storage(draft));

        Assert.Equal([(EngineFixture.S3Storage, "entered")], world.Engine.S3Checks);
        Assert.Equal("entered", world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
        Assert.Equal(S3RepositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], model.Destinations);
        Assert.True(model.SignedIn);

        Assert.Null(model.RemoveS3Storage());
        Assert.Null(model.UseS3Storage(draft));

        Assert.Equal(S3RepositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Equal(1, world.Engine.SetUps);
    }

    [Fact]
    public async Task ChangingS3KeysKeepsTheSavedSecretWhenNoneIsEntered()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = await world.SignedInAsync();

        var draft = Draft(EngineFixture.S3Storage with { Region = "us-west-2" }, " ");

        Assert.Null(await model.CheckS3StorageAsync(draft));
        Assert.Null(model.UseS3Storage(draft));

        Assert.Equal("secret", world.Engine.S3Checks.Single().Secret);
        Assert.Equal("secret", world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
        Assert.True(model.SignedIn);
        Assert.Equal("us-west-2", model.Config.S3?.Region);
        Assert.Equal(RepositoryId, model.Config.S3Repository?.RepositoryId);
    }

    [Fact]
    public async Task ARefusedS3CheckChangesNothing()
    {
        var world = new World();
        world.Engine.CheckS3 = () => Task.FromException(new S3Exception(S3Error.AccessDenied, 403));
        var model = await world.SignedInAsync();

        var error = await model.CheckS3StorageAsync(Draft(EngineFixture.S3Storage, "wrong"));

        Assert.Equal(Text.S3AccessDenied, error);
        Assert.Null(model.Config.S3);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Null(world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
    }

    [Fact]
    public async Task ChoosingS3WithoutASecretAsksForIt()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Equal(Text.S3SecretRequired, await model.CheckS3StorageAsync(Draft(EngineFixture.S3Storage, "")));
        Assert.Empty(world.Engine.S3Checks);
    }

    [Fact]
    public async Task APlainHttpEndpointOnAnyHostIsChecked()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Null(await model.CheckS3StorageAsync(Draft(EngineFixture.S3Storage with { Endpoint = "http://192.168.1.10:9000" }, "secret")));

        Assert.Equal("http://192.168.1.10:9000", Assert.Single(world.Engine.S3Checks).Storage.Endpoint);
    }

    [Fact]
    public async Task ACertificateThatFailsVerificationPointsToTheToggle()
    {
        var world = new World();
        world.Engine.CheckS3 = () => Task.FromException(new HttpRequestException("The SSL connection could not be established.", new AuthenticationException("The remote certificate is invalid.")));
        var model = await world.SignedInAsync();

        var error = await model.CheckS3StorageAsync(Draft(EngineFixture.S3Storage, "secret"));

        Assert.Equal("The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate.", error);
    }

    [Fact]
    public async Task TheCheckUsesTheCertificateChoiceFromTheForm()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        Assert.Null(await model.CheckS3StorageAsync(Draft(EngineFixture.S3Storage, "secret") with { InsecureTls = true }));

        Assert.True(Assert.Single(world.Engine.S3Checks).Storage.InsecureTls);
    }

    [Fact]
    public async Task DeletingTheOnlyS3BackupDeletesItFromTheBucketAndResetsThisPc()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = await world.SignedInAsync();

        model.StartBackupDeletion(BackupDestination.S3);
        for (var attempt = 0; attempt < 100 && model.SignedIn; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.Equal([RepositoryId], world.Engine.S3Deletions);
        Assert.False(model.SignedIn);
        Assert.Null(model.Config.S3);
        Assert.Null(world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
    }

    [Fact]
    public async Task DeletingTheS3BackupKeepsFutoBackupsRunning()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();

        model.StartBackupDeletion(BackupDestination.S3);
        for (var attempt = 0; attempt < 100 && model.BackupDeletion is not BackupDeletionState.Deleted; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.IsType<BackupDeletionState.Deleted>(model.BackupDeletion);
        Assert.Equal([S3RepositoryId], world.Engine.S3Deletions);
        Assert.True(model.SignedIn);
        Assert.Null(model.Config.S3);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal(EngineFixture.MasterKey, world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task DeletingTheS3BackupAfterStoppingFutoKeepsTheKeyAndTheFutoBackup()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();
        Assert.Null(model.StopBackingUpToFuto());

        model.StartBackupDeletion(BackupDestination.S3);
        for (var attempt = 0; attempt < 100 && model.BackupDeletion is not BackupDeletionState.Deleted; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.IsType<BackupDeletionState.Deleted>(model.BackupDeletion);
        Assert.Equal([S3RepositoryId], world.Engine.S3Deletions);
        Assert.Null(model.Config.S3);
        Assert.Null(world.Account.Secrets.Get(SecretKey.S3SecretAccessKey));
        Assert.Equal(EngineFixture.MasterKey, world.Account.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));

        Assert.Null(model.BackUpToFuto());

        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal([BackupDestination.Futo], model.Destinations);
        Assert.True(model.SignedIn);
        Assert.Equal(0, world.Engine.SetUps);
    }

    [Fact]
    public async Task DeletingTheFutoBackupAfterRemovingS3KeepsTheKeyAndTheS3Backup()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();
        Assert.Null(model.RemoveS3Storage());
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.DeleteConnection = () => Task.CompletedTask;

        model.StartBackupDeletion(BackupDestination.Futo);
        for (var attempt = 0; attempt < 100 && model.BackupDeletion is not BackupDeletionState.Deleted; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.IsType<BackupDeletionState.Deleted>(model.BackupDeletion);
        Assert.Null(model.Config.RepositoryId);
        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal(EngineFixture.MasterKey, world.Account.Secrets.Get(SecretKey.MasterKey));

        Assert.Null(model.UseS3Storage(Draft(EngineFixture.S3Storage, "secret")));

        Assert.Equal(S3RepositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Equal([BackupDestination.S3], model.Destinations);
        Assert.True(model.SignedIn);
        Assert.Equal(0, world.Engine.SetUps);
    }

    [Fact]
    public async Task AFutoStorageReplyArrivingAfterSigningOutLeavesTheS3BackupAlone()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        world.Engine.StoredRepositories = [new RemoteRepository(S3RepositoryId, "test-pc", false, ConnectionType: "windows")];
        var model = await world.SignedInAsync();
        var reply = new TaskCompletionSource<IReadOnlyList<RemoteRepository>>();
        world.Account.Repositories = () => reply.Task;
        var refreshing = model.RefreshStorageAsync();

        model.Logout();
        await model.RefreshStorageAsync();
        reply.SetResult([new RemoteRepository("repo-2", "other-pc", false, "connection-2")]);
        await refreshing;

        Assert.Equal(S3RepositoryId, model.ThisRepository?.Id);
        Assert.Empty(model.OtherDevices);
        Assert.False(model.MissingOnService);
    }

    [Fact]
    public async Task AnExpiredFutoSessionLeavesTheStatusToTheWorkingS3Backup()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.True(model.SessionExpired);
        Assert.False(model.HasSession);
        Assert.Equal([BackupDestination.S3], world.Engine.BackedUpTo.Single());
        Assert.NotEqual(Text.StatusSignedOut, model.Status.Title);
        Assert.NotEqual(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task AnExpiredFutoSessionWithNothingElseToBackUpToShowsSignedOut()
    {
        var world = new World();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();

        await model.StartAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(Text.StatusSignedOut, model.Status.Title);
    }

    [Fact]
    public async Task RenamingAnS3BackupWritesItsName()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = await world.SignedInAsync();

        Assert.Null(await model.RenameRepositoryAsync(" Desk "));

        Assert.Equal("Desk", model.ThisRepository?.Name);
        Assert.Empty(world.Account.Updates);
    }

    [Fact]
    public async Task ASetupFailureOnS3IsRetriedWithoutSigningIn()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false, withRepository: false);
        var model = world.Model();
        await model.StartAsync();
        Assert.IsType<LoginState.Failed>(model.Login);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(S3RepositoryId));

        model.RetrySetup();

        Assert.True(model.SignedIn);
        Assert.Equal(S3RepositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Equal(2, world.Engine.SetUps);
    }

    [Fact]
    public async Task MovingS3StorageDropsSnapshotsStillLoadingFromTheOldPlace()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(S3RepositoryId));
        var model = await world.SignedInAsync();
        var moved = EngineFixture.S3Storage with { Bucket = "moved" };
        var fromOldPlace = new TaskCompletionSource<IReadOnlyList<Snapshot>>(TaskCreationOptions.RunContinuationsAsynchronously);
        var fromNewPlace = Snapshot with { Id = "snap-2", ShortId = "snap-2" };
        world.Engine.SnapshotsFor = config => config.S3?.Bucket == moved.Bucket ? Task.FromResult<IReadOnlyList<Snapshot>>([fromNewPlace]) : fromOldPlace.Task;
        var refreshing = model.RefreshSnapshotsAsync();

        Assert.Null(model.UseS3Storage(Draft(moved, " ")));
        await model.RefreshSnapshotsAsync();
        fromOldPlace.SetResult([Snapshot]);
        await refreshing;

        Assert.Equal(S3RepositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Equal([fromNewPlace], model.Snapshots);
    }

    [Fact]
    public async Task NewS3CredentialsWhileSnapshotsLoadReloadThemWithTheNewOnes()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = await world.SignedInAsync();
        var repositoryId = Assert.IsType<string>(model.Config.S3Repository?.RepositoryId);
        var rekeyed = EngineFixture.S3Storage with { AccessKeyId = "NEWKEY", Region = "us-west-2" };
        var withOldKeys = new TaskCompletionSource<IReadOnlyList<Snapshot>>(TaskCreationOptions.RunContinuationsAsynchronously);
        var withNewKeys = new TaskCompletionSource<IReadOnlyList<Snapshot>>(TaskCreationOptions.RunContinuationsAsynchronously);
        var fresh = Snapshot with { Id = "snap-2", ShortId = "snap-2" };
        world.Engine.SnapshotsFor = config => config.S3?.AccessKeyId == rekeyed.AccessKeyId ? withNewKeys.Task : withOldKeys.Task;
        var refreshing = model.RefreshSnapshotsAsync();

        Assert.Null(model.UseS3Storage(Draft(rekeyed, " ")));
        withOldKeys.SetException(new S3Exception(S3Error.AccessDenied, 403));
        await refreshing;

        Assert.Equal(repositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Equal(SnapshotsLoad.Loading, model.SnapshotsLoad);

        withNewKeys.SetResult([fresh]);
        for (var attempt = 0; attempt < 100 && model.SnapshotsLoad == SnapshotsLoad.Loading; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
        Assert.Equal([fresh], model.Snapshots);
        Assert.Null(model.SnapshotsError);
    }

    [Fact]
    public async Task ImportingTheKeyWhileSignedOutOfFutoChecksItAgainstTheS3Backup()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true, signedIn: false);
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var checkedRepositories = new List<string>();
        world.Engine.KeyOpens = (repositoryId, key) =>
        {
            checkedRepositories.Add(repositoryId);
            return key == EngineFixture.MasterKey;
        };
        var model = await world.SignedInAsync();
        Assert.True(model.IsRecoveringLostKey);

        Assert.Null(await model.ImportRecoveryKeyAsync(EngineFixture.MasterKey));

        Assert.Equal([S3RepositoryId], checkedRepositories);
        Assert.True(model.HasMasterKey);
    }

    [Fact]
    public async Task StorageCannotChangeWhileABackupRuns()
    {
        var world = new World();
        var running = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => running.Task;
        var model = await world.SignedInAsync();
        model.BackUpNow();

        Assert.False(model.CanChangeStorage);
        Assert.Equal(Text.ErrorBackupRunning, model.UseS3Storage(Draft(EngineFixture.S3Storage, "secret")));
        Assert.Null(model.Config.S3);
        running.SetResult(new RunRecord { Status = BackupStatus.Complete });
    }

    [Fact]
    public void AnInterruptedRunMarksEveryDestinationInterrupted()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var store = new ConfigStore(world.ConfigFile);
        store.Save(store.Load("test-pc", @"C:\Users\test") with { ActiveRunStartedAt = DateTimeOffset.Parse("2026-11-20T12:00:00Z", CultureInfo.InvariantCulture) });

        var model = world.Model();

        Assert.Equal(BackupStatus.Incomplete, model.Config.LastRun?.Status);
        Assert.Equal(BackupStatus.Incomplete, model.Config.S3Repository?.LastRun?.Status);
        Assert.Equal(2, model.Config.Runs?.Count);
    }

    [Fact]
    public async Task FinishingOnboardingWithOneDestinationOffersTheOther()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = await world.SignedInAsync();

        model.FinishOnboarding([@"C:\Users\test\Documents"], RetentionPresets.All[0], false);

        Assert.True(model.OffersOtherDestination);
        Assert.Equal(BackupDestination.Futo, model.OtherDestination);
        model.DismissOtherDestinationOffer();
        Assert.False(model.OffersOtherDestination);
    }

    [Fact]
    public async Task TheReleasedFutoOnlyConfigKeepsBackingUpToFutoOnly()
    {
        var world = new World();
        File.WriteAllText(world.ConfigFile, State.ConfigStoreTests.ReleasedFutoConfig);
        var model = await world.SignedInAsync();

        model.BackUpNow();

        Assert.Equal([BackupDestination.Futo], world.Engine.BackedUpTo.Single());
        Assert.Null(model.Config.S3);
        Assert.False(model.OffersOtherDestination);
        Assert.Equal(BackupDestination.Futo, model.SnapshotSource);
    }

    [Fact]
    public async Task AKeyChangeThatFailsOnOneDestinationNamesIt()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        world.Engine.ChangeKey = () => Task.FromException<KeyRotationOutcome>(new DestinationFailedException(BackupDestination.S3, new KeyRotationException(KeyRotationError.NewKeyRejected)));
        var model = await world.SignedInAsync();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.Equal($"Your own S3 storage: {Text.ErrorKeyNotAccepted}", Assert.IsType<KeyChange.Failed>(change).Message);
    }

    [Fact]
    public async Task SignedOutWithBothBackupsTheKeyChangeWaitsForSignIn()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();
        Assert.Null(model.RecoveryKeyChangeBlocker);

        model.Logout();
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.True(model.SignedIn);
        Assert.Equal("Sign in to FUTO Backups to change the recovery key. Your backup there uses it too.", model.RecoveryKeyChangeBlocker);
        Assert.False(model.CanChangeRecoveryKey);
        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task SignedOutWithAStoppedFutoBackupTheKeyChangeWaitsForSignIn()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();
        model.StopBackingUpToFuto();

        model.Logout();

        Assert.Equal(Text.SettingsChangeKeySignInFirst, model.RecoveryKeyChangeBlocker);
        Assert.False(model.CanChangeRecoveryKey);
    }

    [Fact]
    public async Task SignedOutWithOnlyS3TheKeyCanChange()
    {
        var world = new World(s3: EngineFixture.S3Storage, signedIn: false);
        var model = await world.SignedInAsync();

        Assert.Null(model.RecoveryKeyChangeBlocker);
        Assert.True(model.CanChangeRecoveryKey);
    }

    [Fact]
    public async Task AStoppedS3BackupBlocksTheKeyChangeUntilItIsTurnedBackOn()
    {
        var world = new World(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();

        Assert.Null(model.RemoveS3Storage());
        var blocker = model.RecoveryKeyChangeBlocker;
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.Equal("Turn your own S3 storage back on to change the recovery key. Your backup there uses it too.", blocker);
        Assert.False(model.CanChangeRecoveryKey);
        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Engine.KeyChanges);

        Assert.Null(model.UseS3Storage(Draft(EngineFixture.S3Storage, "secret")));

        Assert.Equal(S3RepositoryId, model.Config.S3Repository?.RepositoryId);
        Assert.Null(model.RecoveryKeyChangeBlocker);
        Assert.True(model.CanChangeRecoveryKey);
    }

    [Fact]
    public async Task WithOnlyAFutoBackupNothingBlocksTheKeyChange()
    {
        var world = new World();
        var model = await world.SignedInAsync();

        model.Logout();

        Assert.Null(model.RecoveryKeyChangeBlocker);
    }

    [Fact]
    public async Task SigningInAfterStoppingTheOnlyDestinationResumesItWithoutANewSignIn()
    {
        var world = new World();
        var model = await world.SignedInAsync();
        model.StopBackingUpToFuto();

        await model.StartLoginAsync();

        Assert.True(model.SignedIn);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.IsType<LoginState.Idle>(model.Login);
    }
}
