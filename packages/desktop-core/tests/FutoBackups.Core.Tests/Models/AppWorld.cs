using System.ComponentModel;
using System.Globalization;
using System.Threading.Channels;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Models;

internal sealed class MarkedContext : SynchronizationContext
{
    public Task RunAsync(Func<Task> start)
    {
        var previous = Current;
        SetSynchronizationContext(this);
        try
        {
            return start();
        }
        finally
        {
            SetSynchronizationContext(previous);
        }
    }

    public override void Post(SendOrPostCallback d, object? state) => ThreadPool.QueueUserWorkItem(_ =>
    {
        var previous = Current;
        SetSynchronizationContext(this);
        try
        {
            d(state);
        }
        finally
        {
            SetSynchronizationContext(previous);
        }
    });
}

internal sealed class FakeEngine : IBackupEngine
{
    public Func<CancellationToken, Task<RunRecord>> Backup { get; set; } = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete });

    public Func<Task<IReadOnlyList<string>>> Restore { get; set; } = () => Task.FromResult<IReadOnlyList<string>>([]);

    public Func<Task<KeyRotationOutcome>> ChangeKey { get; set; } = () => Task.FromResult(KeyRotationOutcome.Complete);

    public int KeyChanges { get; private set; }

    public bool IsRunning => false;

    public int KeyReads { get; private set; }

    public SynchronizationContext? MasterKeyContext { get; private set; }

    public string MasterKey()
    {
        KeyReads++;
        MasterKeyContext = SynchronizationContext.Current;
        return EngineFixture.MasterKey;
    }

    public string? StoredKey { get; set; } = EngineFixture.MasterKey;

    public SynchronizationContext? StoredKeyReadContext { get; private set; }

    public Exception? StoredKeyFailure { get; set; }

    public Action? BeforeStoredKeyRead { get; set; }

    public string? StoredMasterKey()
    {
        KeyReads++;
        StoredKeyReadContext = SynchronizationContext.Current;
        BeforeStoredKeyRead?.Invoke();
        if (StoredKeyFailure is not null) throw StoredKeyFailure;
        return StoredKey;
    }

    public ISecretStore? Secrets { get; set; }

    public List<string> Imports { get; } = [];

    public void ImportMasterKey(string input)
    {
        var key = RepositoryKeys.NormalizedMasterKey(input) ?? throw new InvalidMasterKeyException();
        Imports.Add(key);
        StoredKey = key;
        Secrets?.Set(SecretKey.MasterKey, key);
    }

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

    public List<AppConfig> BackedUp { get; } = [];

    public Action<EngineActivity>? Reporting { get; private set; }

    public Func<bool>? Interrupted { get; private set; }

    public Task<RunRecord> BackupAsync(AppConfig config, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        BackupAsync(config, onActivity, support, null, cancellation);

    public Task<RunRecord> BackupAsync(AppConfig config, Action<EngineActivity> onActivity, ISupportLogSink? support, Func<bool>? isInterrupted, CancellationToken cancellation)
    {
        BackedUp.Add(config);
        Reporting = onActivity;
        Support = support;
        Interrupted = isInterrupted;
        support?.Add("stdout", "backup", @"open C:\Users\test\Documents\taxes.pdf");
        return Backup(cancellation);
    }

    public IReadOnlyList<Snapshot> SnapshotList { get; set; } = [];

    public Queue<TaskCompletionSource<IReadOnlyList<Snapshot>>> PendingSnapshots { get; } = new();

    public Action<AppConfig>? ListingSnapshots { get; set; }

    public Task<IReadOnlyList<Snapshot>> SnapshotsAsync(AppConfig config, CancellationToken cancellation = default)
    {
        ListingSnapshots?.Invoke(config);
        return PendingSnapshots.TryDequeue(out var pending) ? pending.Task.WaitAsync(cancellation) : Task.FromResult(SnapshotList);
    }

    public Func<Task<IReadOnlyList<SnapshotEntry>>> DirectoryEntries { get; set; } = () => throw new NotSupportedException();

    public Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(AppConfig config, string snapshotId, string path, CancellationToken cancellation = default) => DirectoryEntries();

    public List<(string SnapshotId, IReadOnlyList<RestoreItem> Items)> FolderRestores { get; } = [];

    public List<(string SnapshotId, IReadOnlyList<SnapshotEntry> Selection, string Target)> SelectionRestores { get; } = [];

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<RestoreItem> items, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default)
    {
        FolderRestores.Add((snapshotId, items));
        return Restoring(support);
    }

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<SnapshotEntry> selection, string target, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default)
    {
        SelectionRestores.Add((snapshotId, selection, target));
        return Restoring(support);
    }

    private Task<IReadOnlyList<string>> Restoring(ISupportLogSink? support)
    {
        Support = support;
        support?.Add("stdout", "restore", @"restored C:\Users\test\Documents\taxes.pdf");
        return Restore();
    }

    public Func<Task<IReadOnlyList<RemoteRepository>>> RepositoriesOfThisType { get; set; } = () => throw new NotSupportedException();

    public Task<IReadOnlyList<RemoteRepository>> RepositoriesOfThisTypeAsync(AppConfig config, CancellationToken cancellation = default) => RepositoriesOfThisType();

    public Task<IReadOnlyList<RemoteRepository>> OtherRepositoriesAsync(AppConfig config, CancellationToken cancellation = default) => throw new NotSupportedException();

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

    public Func<CancellationToken, Task<bool>> FinishRotation { get; set; } = _ => Task.FromResult(false);

    public Task<bool> FinishPendingKeyRotationAsync(AppConfig config, CancellationToken cancellation = default) => FinishRotation(cancellation);

    public long? LocalSize { get; set; }

    public Exception? SizeFailure { get; set; }

    public Task<long?> RepositorySizeAsync(AppConfig config, CancellationToken cancellation = default) =>
        SizeFailure is { } error ? Task.FromException<long?>(error) : Task.FromResult(LocalSize);

    public Task UpdateThrottleAsync(Throttle throttle) => Task.CompletedTask;

    public List<AppConfig> ScheduleReports { get; } = [];

    public TaskCompletionSource? HoldScheduleReports { get; set; }

    public async Task ReportScheduleAsync(AppConfig config, TimeZoneInfo zone, CancellationToken cancellation = default)
    {
        ScheduleReports.Add(config);
        if (HoldScheduleReports is { } hold) await hold.Task;
    }

    public List<(AppConfig Config, SpeedTestTrigger Trigger)> SpeedTests { get; } = [];

    public Func<Action<SpeedTestEvent>, CancellationToken, Task<SpeedTestResult>> TestSpeed { get; set; } =
        (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.Network));

    public Task<SpeedTestResult> TestSpeedAsync(AppConfig config, SpeedTestTrigger trigger, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default)
    {
        SpeedTests.Add((config, trigger));
        return TestSpeed(onEvent, cancellation);
    }

    public Func<SpeedTestImageTheme, Task<byte[]>> DrawSpeedTest { get; set; } = theme => Task.FromResult<byte[]>([(byte)theme]);

    public Task<byte[]> DrawSpeedTestAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default) => DrawSpeedTest(theme);
}

internal sealed class FakeAccount(ISecretStore secrets) : IAccountService
{
    public Func<Task<IReadOnlyList<RemoteRepository>>> Repositories { get; set; } =
        () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(AppWorld.RepositoryId, "test-pc", false, "connection-1")]);

    public ISecretStore Secrets { get; } = secrets;

    public ServerInfo Server { get; set; } = new(new Uri("https://api.example/"));

    public Func<Uri, Task<ServerInfo>>? Resolve { get; set; }

    public Task<ServerInfo> ResolveAsync(Uri server, CancellationToken cancellation = default) => Resolve?.Invoke(server) ?? Task.FromResult(Server);

    public Task<DeviceAuthorization> StartDeviceAuthorizationAsync(Uri server, CancellationToken cancellation = default) =>
        Task.FromResult(new DeviceAuthorization("device", "BXKR-TQLM", "https://futo.cloud/device", null, 900, 5));

    public string IssuedToken { get; set; } = "token";

    public Dictionary<string, AuthInfo> AccountsByToken { get; } = [];

    public System.Collections.Concurrent.ConcurrentQueue<string?> SignedOutTokens { get; } = new();

    public Task<string> WaitForTokenAsync(Uri server, DeviceAuthorization authorization, string connectionName, CancellationToken cancellation = default) => Task.FromResult(IssuedToken);

    public System.Collections.Concurrent.ConcurrentQueue<(Uri Server, string? Token)> Clients { get; } = new();

    public Task<IAccountApi> ClientAsync(Uri server, string? token, CancellationToken cancellation = default)
    {
        Clients.Enqueue((server, token));
        return Task.FromResult<IAccountApi>(new FakeSession(this, server, token));
    }

    public Task OpenBrowserAsync(Uri url) => Task.CompletedTask;

    public Func<Task<AuthInfo>> Me { get; set; } = () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1"));

    public Task<AuthInfo> MeAsync(CancellationToken cancellation = default) => Me();

    public Func<Task> Logout { get; set; } = () => Task.CompletedTask;

    public Task LogoutAsync(CancellationToken cancellation = default) => Logout();

    public int RepositoryListings { get; private set; }

    public Task<IReadOnlyList<RemoteRepository>> ListRepositoriesAsync(CancellationToken cancellation = default)
    {
        RepositoryListings++;
        return Repositories();
    }

    public List<(string Action, string RepositoryId)> Tickets { get; } = [];

    public List<(string? Name, bool? Worm)> Updates { get; } = [];

    public Func<RemoteRepository, Task<RemoteRepository>> UpdateReply { get; set; } = Task.FromResult;

    public Task<RemoteRepository> UpdateRepositoryAsync(string repositoryId, string? name = null, bool? worm = null, CancellationToken cancellation = default)
    {
        Updates.Add((name, worm));
        return UpdateReply(new RemoteRepository(repositoryId, name ?? "test-pc", worm ?? false, "connection-1"));
    }

    public Func<Task<Uri>> TicketReply { get; set; } = () => Task.FromResult(new Uri("https://futo.cloud/ticket"));

    public Task<Uri> CreateTicketAsync(string action, string repositoryId, CancellationToken cancellation = default)
    {
        Tickets.Add((action, repositoryId));
        return TicketReply();
    }

    public Func<CancellationToken, Task> DeleteConnection { get; set; } = _ => throw new NotSupportedException();

    public List<string> ConnectionDeletions { get; } = [];

    public Task DeleteConnectionAsync(string id, CancellationToken cancellation = default)
    {
        ConnectionDeletions.Add(id);
        return DeleteConnection(cancellation);
    }

    public TaskCompletionSource<SupportSession>? PendingSupportSession { get; set; }

    public List<string> SupportBatches { get; } = [];

    public Func<Task<int>> BatchReply { get; set; } = () => Task.FromResult(200);

    public TaskCompletionSource FinalBatchSent { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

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

    public Func<Task<IReadOnlyList<SpeedTestResult>>> SpeedTests { get; set; } = () => Task.FromResult<IReadOnlyList<SpeedTestResult>>([]);

    public List<string?> AnnouncementTokens { get; } = [];

    public List<Uri> AnnouncementServers { get; } = [];

    public Func<string?, Task<IReadOnlyList<Announcement>>> AnnouncementsFor { get; set; } = _ => Task.FromResult<IReadOnlyList<Announcement>>([]);
}

internal sealed class FakeSession(FakeAccount account, Uri server, string? sessionToken) : IAccountApi
{
    public Task<AuthInfo> MeAsync(CancellationToken cancellation = default) =>
        sessionToken is not null && account.AccountsByToken.TryGetValue(sessionToken, out var other) ? Task.FromResult(other) : account.MeAsync(cancellation);

    public Task LogoutAsync(CancellationToken cancellation = default)
    {
        account.SignedOutTokens.Enqueue(sessionToken);
        return account.LogoutAsync(cancellation);
    }

    public Task<IReadOnlyList<RemoteRepository>> ListRepositoriesAsync(CancellationToken cancellation = default) => account.ListRepositoriesAsync(cancellation);

    public Task<RemoteRepository> UpdateRepositoryAsync(string repositoryId, string? name = null, bool? worm = null, CancellationToken cancellation = default) =>
        account.UpdateRepositoryAsync(repositoryId, name, worm, cancellation);

    public Task<Uri> CreateTicketAsync(string action, string repositoryId, CancellationToken cancellation = default) => account.CreateTicketAsync(action, repositoryId, cancellation);

    public Task DeleteConnectionAsync(string id, CancellationToken cancellation = default) => account.DeleteConnectionAsync(id, cancellation);

    public Task SubmitStructuredLogAsync(StructuredLog log, CancellationToken cancellation = default) => account.SubmitStructuredLogAsync(log, cancellation);

    public Task<SupportSession> CreateSupportSessionAsync(string jobId, string jobName, bool includesPaths, string clientVersion, CancellationToken cancellation = default) =>
        account.PendingSupportSession?.Task ?? Task.FromResult(new SupportSession("session-1", "stream-token", "https://logs.example/batches", DateTimeOffset.Now.AddHours(1)));

    public Task<SupportSession> RefreshSupportSessionAsync(string sessionId, CancellationToken cancellation = default) => CreateSupportSessionAsync(sessionId, "backup", false, "0", cancellation);

    public Task<int> SendSupportBatchAsync(Uri url, string token, byte[] gzippedLines, int sequence, int droppedLines, bool final, CancellationToken cancellation = default) =>
        account.SendSupportBatchAsync(url, token, gzippedLines, sequence, droppedLines, final, cancellation);

    public Task<IReadOnlyList<Announcement>> ListAnnouncementsAsync(CancellationToken cancellation = default)
    {
        account.AnnouncementTokens.Add(sessionToken);
        account.AnnouncementServers.Add(server);
        return account.AnnouncementsFor(sessionToken);
    }

    public Task<IReadOnlyList<SpeedTestResult>> ListSpeedTestsAsync(CancellationToken cancellation = default) => account.SpeedTests();
}

internal sealed class FakePlatform : IPlatform
{
    private ChannelWriter<Action>? capturedPosts;

    public OwnerCheck Owner { get; set; } = OwnerCheck.Confirmed;

    public Func<Task<OwnerCheck>>? OwnerReply { get; set; }

    public DesktopPlatform Desktop { get; set; } = DesktopPlatform.Windows;

    public string ComputerName => "test-pc";

    public string Home { get; set; } = @"C:\Users\test";

    public string AppVersion => "0.0.0";
    public IDiagnosticReport? Diagnostics { get; set; }

    public bool AllowsServerSelection { get; set; } = true;

    public bool LaunchAtLogin { get; set; }

    public System.Collections.Concurrent.ConcurrentQueue<Action>? Posted { get; set; }

    public ChannelReader<Action> CapturePosts()
    {
        var channel = Channel.CreateUnbounded<Action>();
        capturedPosts = channel.Writer;
        return channel.Reader;
    }

    public void Post(Action action)
    {
        if (capturedPosts is { } writer)
        {
            writer.TryWrite(action);
            return;
        }

        if (Posted is { } queue)
        {
            queue.Enqueue(action);
            return;
        }

        action();
    }

    public bool Opens { get; set; } = true;

    public List<Uri> Opened { get; } = [];

    public Task<bool> OpenAsync(Uri url)
    {
        Opened.Add(url);
        return Task.FromResult(Opens);
    }

    public List<FailureNotice> Notices { get; } = [];

    public void ShowFailureNotification(FailureNotice notice) => Notices.Add(notice);

    public void WithdrawFailureNotifications()
    {
    }

    public int OwnerChecks { get; private set; }

    public Task<OwnerCheck> ConfirmOwnerAsync(string reason)
    {
        OwnerChecks++;
        return OwnerReply?.Invoke() ?? Task.FromResult(Owner);
    }

    public MachineState MachineNow { get; set; } = new(true, true, false, true, []);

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

    public Dictionary<string, string> LinkTargets { get; } = [];

    public IReadOnlyList<string> MandatoryExclusions { get; set; } = [];

    public Func<IEnumerable<string>, IReadOnlyList<string>>? NormalizeFolders { get; set; }

    public IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths) =>
        NormalizeFolders?.Invoke(paths) ?? [.. paths.Select(path => LinkTargets.GetValueOrDefault(path, path))];

    public IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders) => MandatoryExclusions;

    public event Action? MachineChanged;

    public void ChangeMachine(MachineState machine)
    {
        MachineNow = machine;
        MachineChanged?.Invoke();
    }

    private sealed class Hold(FakePlatform owner) : IDisposable
    {
        public void Dispose() => owner.AwakeHolds--;
    }
}

internal sealed class AppWorld
{
    public const string RepositoryId = "repo-1";

    private readonly string directory = Directory.CreateTempSubdirectory("futo-app-").FullName;

    public FakeEngine Engine { get; } = new();

    public FakeAccount Account { get; }

    public FakePlatform Platform { get; } = new();

    public AppWorld(Func<ISecretStore, ISecretStore>? wrapSecrets = null, Uri? server = null, bool withRepository = true, string? accountId = null)
    {
        ISecretStore secrets = new InMemorySecretStore(new() { [SecretKey.AccessToken] = "token", [SecretKey.MasterKey] = EngineFixture.MasterKey });
        Account = new FakeAccount(wrapSecrets?.Invoke(secrets) ?? secrets);
        Engine.Secrets = Account.Secrets;
        new ConfigStore(ConfigFile).Save(AppConfig.Defaults("test-pc", @"C:\Users\test", DesktopPlatform.Windows) with
        {
            ServerUrl = server ?? AppConfig.ProductionServerUrl,
            RepositoryId = withRepository ? RepositoryId : null,
            AccountId = accountId,
            Folders = [@"C:\Users\test\Documents"],
            RecoveryKeyConfirmedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
            TelemetryConsentedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
            OnboardingCompletedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
        });
    }

    public string ConfigFile => Path.Combine(directory, "config.json");

    public AutomaticSpeedTests? AutomaticSpeedTests { get; init; }

    public AppModel Model(string? missingHelper = null, IReadOnlyList<TimeSpan>? retryDelays = null) => new(missingHelper is null ? Engine : null, Account, new ConfigStore(ConfigFile), new LocalFiles(ConfigFile, Path.Combine(directory, "Cache")), Platform, missingHelper, retryDelays, automaticSpeedTests: AutomaticSpeedTests);

    public async Task<AppModel> SignedInAsync(IReadOnlyList<TimeSpan>? retryDelays = null)
    {
        var model = Model(retryDelays: retryDelays);
        await model.StartAsync();
        await model.FlushConfigAsync();
        Assert.True(model.SignedIn);
        return model;
    }

    public static YuccaApiException Unauthorized() => new("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null);

    public static EngineException ResticRejected() => new(EngineError.Restic, "Fatal: unable to open config file: Stat: unexpected HTTP response (401): 401 Unauthorized", 1);

    public static TaskCompletionSource<IReadOnlyList<Snapshot>> FailedListing(Exception error)
    {
        var listing = new TaskCompletionSource<IReadOnlyList<Snapshot>>();
        listing.SetException(error);
        return listing;
    }
}
