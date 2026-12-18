using System.Collections.Concurrent;
using System.Globalization;

using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Presentation.Mock;

public static class MockServices
{
    public const string RealAutostart = "real-autostart";
    public const string SignInFails = "sign-in-fails";
    public const string SetupWaits = "setup-waits";
    public const string LosesKey = "loses-key";
    public const string PreparationWaits = "preparation-waits";
    public const string ManySnapshots = "many-snapshots";
    public const string NoSnapshots = "no-snapshots";
    public const string SlowSnapshots = "slow-snapshots";
    public const string SnapshotsFail = "snapshots-fail";
    public const string ListingFails = "listing-fails";
    public const string KeyChangeWaits = "key-change-waits";
    public const string KeyChangeFails = "key-change-fails";
    public const string ResetLeavesSecrets = "reset-leaves-secrets";
    public const string UnlinkWaits = "unlink-waits";
    public const string DeleteSlow = "delete-slow";
    public const string DeleteAlreadyGone = "delete-already-gone";
    public const string DeleteKeepsConnection = "delete-keeps-connection";
    public const string DeleteConnectionFails = "delete-connection-fails";
    public const string DeleteTimesOut = "delete-times-out";
    public const string DeleteSessionExpired = "delete-session-expired";
    public const string WriteOnceRepository = "write-once-repository";
    public const string CleanUpFails = "clean-up-fails";

    public static string Folder => Path.Combine(Path.GetTempPath(), "FUTO Backups Mock");

    public static void Arm(string trigger) => File.WriteAllText(Path.Combine(Folder, trigger), string.Empty);

    internal static bool Fired(string trigger)
    {
        var path = Path.Combine(Folder, trigger);
        if (!File.Exists(path)) return false;
        File.Delete(path);
        return true;
    }

    internal static bool IsArmed(string trigger) => File.Exists(Path.Combine(Folder, trigger));

    public static AppModel Model(IPlatform platform) => Model(platform, usePlatformInteractions: false);

    public static AppModel Model(IPlatform platform, bool usePlatformInteractions, ISkippedMounts? mounts = null)
    {
        var directory = Folder;
        Directory.CreateDirectory(directory);
        var secrets = new MockSecretStore();
        var account = new MockAccount(secrets);
        var config = Path.Combine(directory, "config.json");
        var files = new LocalFiles(config, Path.Combine(directory, "Cache"));
        var engine = new MockEngine(secrets, platform.Home, platform.Desktop, account.RepositoryCreated, mounts ?? new NoSkippedMounts());
        return new AppModel(engine, account, new ConfigStore(config), files, new MockPlatform(platform, usePlatformInteractions), null);
    }
}

internal sealed class MockPlatform(IPlatform platform, bool usePlatformInteractions) : IPlatform
{
    private bool launchAtLogin;

    public DesktopPlatform Desktop => platform.Desktop;

    public string ComputerName => platform.ComputerName;

    public string Home => platform.Home;

    public string AppVersion => platform.AppVersion;

    public bool AllowsServerSelection => true;

    public bool LaunchAtLogin
    {
        get => MockServices.IsArmed(MockServices.RealAutostart) ? platform.LaunchAtLogin : launchAtLogin;
        set
        {
            if (MockServices.IsArmed(MockServices.RealAutostart))
            {
                platform.LaunchAtLogin = value;
            }
            else
            {
                launchAtLogin = value;
            }
        }
    }

    public void Post(Action action) => platform.Post(action);

    public Task<bool> OpenAsync(Uri url) => usePlatformInteractions ? platform.OpenAsync(url) : Task.FromResult(true);

    public void ShowFailureNotification(FailureNotice notice) => platform.ShowFailureNotification(notice);

    public void WithdrawFailureNotifications() => platform.WithdrawFailureNotifications();

    public Task<OwnerCheck> ConfirmOwnerAsync(string message) =>
        usePlatformInteractions ? platform.ConfirmOwnerAsync(message) : Task.FromResult(OwnerCheck.Confirmed);

    public MachineState Machine() => platform.Machine();

    public IDisposable KeepAwake() => platform.KeepAwake();

    public IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths) => platform.NormalizedFolders(paths);

    public IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders) => platform.MandatoryExcludedPaths(folders);

    public event Action? MachineChanged
    {
        add => platform.MachineChanged += value;
        remove => platform.MachineChanged -= value;
    }
}

internal sealed class MockAccount(ISecretStore secrets) : IAccountService, IAccountApi
{
    public ISecretStore Secrets { get; } = secrets;

    public Task<ServerInfo> ResolveAsync(Uri server, CancellationToken cancellation = default) => Task.FromResult(new ServerInfo(server));

    public Task<DeviceAuthorization> StartDeviceAuthorizationAsync(Uri server, CancellationToken cancellation = default) =>
        MockServices.Fired(MockServices.SignInFails)
            ? Task.FromException<DeviceAuthorization>(new HttpRequestException("connect failed", new System.Net.Sockets.SocketException(10061)))
            : Task.FromResult(new DeviceAuthorization("mock-device", "BXKR-TQLM", "https://futo.cloud/device", "https://futo.cloud/device?code=BXKR-TQLM", 900, 5));

    public async Task<string> WaitForTokenAsync(Uri server, DeviceAuthorization authorization, string connectionName, CancellationToken cancellation = default)
    {
        await Task.Delay(TimeSpan.FromSeconds(12), cancellation);
        return "mock-token";
    }

    public Task<IAccountApi> ClientAsync(Uri server, string? token, CancellationToken cancellation = default) => Task.FromResult<IAccountApi>(this);

    public Task OpenBrowserAsync(Uri url) => Task.CompletedTask;

    public Task<AuthInfo> MeAsync(CancellationToken cancellation = default) => Task.FromResult(new AuthInfo("mock-user", "Sam", "sam@example.com", "mock-connection", new Dictionary<string, bool> { [AuthInfo.SupportLogStreaming] = true }));

    public Task LogoutAsync(CancellationToken cancellation = default) =>
        MockServices.Fired(MockServices.UnlinkWaits) ? Task.Delay(TimeSpan.FromSeconds(6), cancellation) : Task.CompletedTask;

    private (string Id, DateTimeOffset At)? deletion;
    private string name = Environment.MachineName;
    private bool worm;
    private DateTimeOffset? wormOffAt;

    private bool Worm => (worm || MockServices.IsArmed(MockServices.WriteOnceRepository)) && (wormOffAt is not { } off || DateTimeOffset.Now < off);

    public void RepositoryCreated() => deletion = null;

    public Task<IReadOnlyList<RemoteRepository>> ListRepositoriesAsync(CancellationToken cancellation = default) =>
        Task.FromResult<IReadOnlyList<RemoteRepository>>(new RemoteRepository[]
        {
            new RemoteRepository(MockEngine.RepositoryId, name, Worm, "mock-connection", "windows", 48_213_000_000),
            new RemoteRepository("mock-laptop", "sam-laptop", false, "mock-laptop-connection", "windows", 112_000_000_000),
            new RemoteRepository("mock-old-desktop", "old-desktop", false, "mock-connection", "linux", 31_000_000_000),
        }.Where(repository => repository.Id != "mock-old-desktop" || MockServices.IsArmed(MockServices.DeleteKeepsConnection))
            .Where(repository => repository.Id != MockEngine.RepositoryId || !MockServices.IsArmed(MockServices.DeleteAlreadyGone))
            .Where(repository => deletion is not { } pending || DateTimeOffset.Now < pending.At || repository.Id != pending.Id).ToList());

    public Task<RemoteRepository> UpdateRepositoryAsync(string repositoryId, string? name = null, bool? worm = null, CancellationToken cancellation = default)
    {
        this.name = name ?? this.name;
        if (worm is { } writeOnce)
        {
            this.worm = writeOnce;
            wormOffAt = null;
        }

        return Task.FromResult(new RemoteRepository(repositoryId, this.name, Worm, "mock-connection", "windows"));
    }

    public async Task<Uri> CreateTicketAsync(string action, string repositoryId, CancellationToken cancellation = default)
    {
        if (action == TicketActions.DisableWriteOnce)
        {
            wormOffAt = DateTimeOffset.Now.AddSeconds(20);
            return new Uri("https://futo.cloud/disable-write-once");
        }

        await SlowDeletionAsync(cancellation);
        if (MockServices.Fired(MockServices.DeleteTimesOut)) throw new BackupDeletionException(BackupDeletionError.TimedOut);
        if (MockServices.Fired(MockServices.DeleteSessionExpired)) throw new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null);
        deletion = (repositoryId, DateTimeOffset.Now.AddSeconds(20));
        return new Uri("https://futo.cloud/delete");
    }

    public async Task DeleteConnectionAsync(string id, CancellationToken cancellation = default)
    {
        await SlowDeletionAsync(cancellation);
        if (MockServices.IsArmed(MockServices.DeleteKeepsConnection) || MockServices.Fired(MockServices.DeleteConnectionFails))
        {
            throw new YuccaApiException("Bad Request", 400, "{\"message\":\"The connection still has repositories.\"}", new Dictionary<string, IEnumerable<string>>(), null);
        }
    }

    private static Task SlowDeletionAsync(CancellationToken cancellation) =>
        MockServices.IsArmed(MockServices.DeleteSlow) ? Task.Delay(TimeSpan.FromSeconds(10), cancellation) : Task.CompletedTask;

    public Task<SupportSession> CreateSupportSessionAsync(string jobId, string jobName, bool includesPaths, string clientVersion, CancellationToken cancellation = default) =>
        Task.FromResult(new SupportSession("7f3c2a9e-mock", "mock-token", "https://logs.futo.cloud/batches", DateTimeOffset.Now.AddHours(1)));

    public Task<SupportSession> RefreshSupportSessionAsync(string sessionId, CancellationToken cancellation = default) => CreateSupportSessionAsync(sessionId, "backup", false, "mock", cancellation);

    public Task<int> SendSupportBatchAsync(Uri url, string token, byte[] gzippedLines, int sequence, int droppedLines, bool final, CancellationToken cancellation = default) => Task.FromResult(200);

    public Task SubmitStructuredLogAsync(StructuredLog log, CancellationToken cancellation = default) => Task.CompletedTask;

    private static readonly IReadOnlyList<Announcement> Announcements =
    [
        new Announcement(
            "mock-maintenance",
            "Scheduled maintenance",
            "Backups may pause for up to an hour on Sunday from 02:00 UTC.\nThey will pick up where they left off.",
            AnnouncementSeverity.Warning,
            true,
            new AnnouncementLink("Read more", new Uri("https://futo.cloud/status")),
            DateTimeOffset.Now.AddDays(7)),
    ];

    public Task<IReadOnlyList<Announcement>> ListAnnouncementsAsync(CancellationToken cancellation = default) => Task.FromResult(Announcements);
}

internal sealed class MockEngine(ISecretStore secrets, string home, DesktopPlatform desktop, Action repositoryCreated, ISkippedMounts mounts) : IBackupEngine
{
    public const string RepositoryId = "0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f";

    private const long TotalBytes = 48_213_000_000;
    private readonly List<Snapshot> snapshots = Enumerable.Range(1, 8)
        .Select(index => Snapshot(home, DateTimeOffset.Now.AddHours(-index * 19), index == 8 ? null : 40_000_000L * index, index == 2 ? [DiskSnapshotTags.Partial] : null))
        .ToList();

    private readonly List<Snapshot> s3Snapshots = Enumerable.Range(1, 3)
        .Select(index => Snapshot(home, DateTimeOffset.Now.AddHours(-index * 23), 38_000_000L * index))
        .ToList();

    private int backups;
    private int restores;
    private int keyChanges;
    private readonly string attemptsFile = Path.Combine(Path.GetTempPath(), "FUTO Backups Mock", "attempts.txt");
    private Throttle liveThrottle = Throttle.Unthrottled;
    private UploadSpeedMeter? liveMeter;

    public bool IsRunning { get; private set; }

    public string MasterKey()
    {
        if (secrets.Get(SecretKey.MasterKey) is { } stored) return stored;
        var key = RepositoryKeys.GenerateMasterKey();
        secrets.Set(SecretKey.MasterKey, key);
        return key;
    }

    public string? StoredMasterKey() => secrets.Get(SecretKey.MasterKey);

    public void ImportMasterKey(string input) =>
        secrets.Set(SecretKey.MasterKey, RepositoryKeys.NormalizedMasterKey(input) ?? throw new InvalidMasterKeyException());

    public const string S3RepositoryId = "6d2c8e41-7a3b-4f10-b5c9-2e8d1f4a7c63";

    public async Task<RepositorySetup> SetUpRepositoryAsync(AppConfig config, bool offeringExisting, CancellationToken cancellation = default)
    {
        if (MockServices.Fired(MockServices.SetupWaits))
        {
            await Task.Delay(TimeSpan.FromSeconds(8), cancellation);
        }

        if (config.UsesS3) return new RepositorySetup.Ready(S3RepositoryId);
        repositoryCreated();
        return new RepositorySetup.Ready(RepositoryId);
    }

    public Task<BackupRun> BackupAsync(AppConfig config, Action<BackupDestination, EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        BackupAsync(config, onActivity, support, null, cancellation);

    public async Task<BackupRun> BackupAsync(AppConfig config, Action<BackupDestination, EngineActivity> onActivity, ISupportLogSink? support, Func<bool>? isInterrupted, CancellationToken cancellation)
    {
        var destinations = config.Target == BackupDestination.Futo ? config.Destinations(secrets.Get(SecretKey.AccessToken) is not null) : [config.Target];
        var run = ++backups;
        IsRunning = true;
        liveThrottle = config.Throttle;
        try
        {
            async Task<DestinationRun> Simulate(BackupDestination destination)
            {
                var view = config.For(destination);
                try
                {
                    var record = destination == BackupDestination.S3
                        ? await SimulateS3BackupAsync(run, activity => onActivity(destination, activity), isInterrupted, cancellation)
                        : await SimulateFutoBackupAsync(view, run, activity => onActivity(destination, activity), isInterrupted, cancellation);
                    return new DestinationRun(destination, record);
                }
                catch (Exception error) when (error is not OperationCanceledException and not EngineException)
                {
                    return new DestinationRun(destination, new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Failed, Message = ErrorMessage.Text(error, view.DestinationDisplayName) });
                }
                finally
                {
                    onActivity(destination, new EngineActivity.Done());
                }
            }

            if (!config.BackupOrder.IsSequential() || destinations.Count < 2) return new BackupRun(await Task.WhenAll(destinations.Select(Simulate)));
            var ordered = config.BackupOrder.Arrange(destinations);
            foreach (var waiting in ordered.Skip(1))
            {
                onActivity(waiting, new EngineActivity.Waiting());
            }

            var records = new List<DestinationRun>();
            foreach (var destination in ordered)
            {
                records.Add(cancellation.IsCancellationRequested
                    ? new DestinationRun(destination, new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Cancelled })
                    : await Simulate(destination));
            }

            return new BackupRun(records);
        }
        finally
        {
            IsRunning = false;
            liveMeter = null;
        }
    }

    private async Task<RunRecord> SimulateFutoBackupAsync(AppConfig config, int run, Action<EngineActivity> onActivity, Func<bool>? isInterrupted, CancellationToken cancellation)
    {
        var started = DateTimeOffset.Now;
        try
        {
            onActivity(new EngineActivity.Preparing());
            if (MockServices.Fired(MockServices.LosesKey))
            {
                secrets.Delete(SecretKey.MasterKey);
                throw new EngineException(EngineError.MissingMasterKey);
            }

            if (MockServices.Fired(MockServices.PreparationWaits))
            {
                await Task.Delay(TimeSpan.FromSeconds(30), cancellation);
            }

            var attempt = (File.Exists(attemptsFile) ? int.Parse(File.ReadAllText(attemptsFile), CultureInfo.InvariantCulture) : 0) + 1;
            File.WriteAllText(attemptsFile, attempt.ToString(CultureInfo.InvariantCulture));
            if (attempt % 3 == 0) throw new HttpRequestException("connect failed", new System.Net.Sockets.SocketException(10061));
            await Task.Delay(1500, cancellation);
            var meter = liveMeter = new UploadSpeedMeter(liveThrottle);
            var random = new Random(7);
            long uploaded = 0;
            for (var step = 0; step <= 100; step++)
            {
                await Task.Delay(400, cancellation);
                var sent = 4_800_000L + random.Next(0, 3_200_000);
                uploaded += meter.Limit?.ActiveLimit(DateTime.Now) is { } limit ? Math.Min(sent, (long)(limit * 1.2)) : sent;
                var speed = meter.Record(uploaded, step * 1.2);
                var fraction = step / 100.0;
                onActivity(new EngineActivity.BackingUp(new BackupProgress(fraction, 182_340, (int)(182_340 * fraction), TotalBytes, (long)(TotalBytes * fraction), (int)((1 - fraction) * 15)), speed));
            }

            onActivity(new EngineActivity.Finishing(FinishingStep.CheckingCloudOnlyFiles));
            await Task.Delay(1000, cancellation);
            onActivity(new EngineActivity.Pruning());
            var pruneStartedAt = DateTimeOffset.Now;
            await Task.Delay(1000, cancellation);
            var snapshot = Snapshot(home, DateTimeOffset.Now, 120_000_000);
            snapshots.Insert(0, snapshot);
            var cleanUp = new CleanUpOutcome(BackupStatus.Complete, pruneStartedAt, DateTimeOffset.Now);
            var record = new RunRecord { StartedAt = started, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Complete, SnapshotId = snapshot.Id, FilesNew = 37, DataAdded = snapshot.DataAdded, FilesProcessed = 182_340, BytesProcessed = TotalBytes, CleanUp = cleanUp };
            var units = await mounts.FindAsync(config.Folders, cancellation);
            var skipped = units.Select(DiskSnapshotReasons.Warning).ToList();
            var unreadable = run % 2 != 0;
            var cleanUpFails = MockServices.Fired(MockServices.CleanUpFails);
            if (cleanUpFails)
            {
                var failure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, "Fatal: unable to create lock in backend: repository is already locked by PID 4127 on sam-laptop");
                record = record with { Message = failure, CleanUp = cleanUp with { Status = BackupStatus.Failed, Message = failure } };
                unreadable = false;
            }

            if (!unreadable && skipped.Count == 0) return record;
            BackupWarning[] unread = unreadable ? desktop.PathStyle == PathStyle.Windows ? WindowsWarnings() : LinuxWarnings() : [];
            var warnings = new BackupWarnings([.. skipped, .. unread], skipped.Count + unread.Length, units.Count(unit => DiskSnapshotReasons.IsSkippedEveryRun(unit.Reason)));
            var cloudOnly = unreadable && desktop.ExcludesCloudFiles
                ? new CloudOnlySkip(2, 3_420_000_000, [Path.Combine(home, "OneDrive", "Photos", "2019") + "\\", Path.Combine(home, "OneDrive", "Documents", "Lease.pdf")])
                : null;
            return WithWarnings(record, warnings, cloudOnly);
        }
        catch (OperationCanceledException)
        {
            return new RunRecord { StartedAt = started, FinishedAt = DateTimeOffset.Now, Status = isInterrupted?.Invoke() == true ? BackupStatus.Incomplete : BackupStatus.Cancelled };
        }
    }

    private async Task<RunRecord> SimulateS3BackupAsync(int run, Action<EngineActivity> onActivity, Func<bool>? isInterrupted, CancellationToken cancellation)
    {
        var started = DateTimeOffset.Now;
        try
        {
            onActivity(new EngineActivity.Preparing());
            await Task.Delay(800, cancellation);
            for (var step = 0; step <= 100; step++)
            {
                await Task.Delay(250, cancellation);
                var fraction = step / 100.0;
                onActivity(new EngineActivity.BackingUp(new BackupProgress(fraction, 182_340, (int)(182_340 * fraction), TotalBytes, (long)(TotalBytes * fraction), (int)((1 - fraction) * 25)), null));
                if (run % 2 == 1 && step == 40) throw new S3Exception(S3Error.BucketNotFound, 404);
            }

            onActivity(new EngineActivity.Pruning());
            await Task.Delay(800, cancellation);
            var snapshot = Snapshot(home, DateTimeOffset.Now, 118_000_000);
            s3Snapshots.Insert(0, snapshot);
            return new RunRecord { StartedAt = started, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Complete, SnapshotId = snapshot.Id, FilesNew = 37, DataAdded = snapshot.DataAdded, FilesProcessed = 182_340, BytesProcessed = TotalBytes };
        }
        catch (OperationCanceledException)
        {
            return new RunRecord { StartedAt = started, FinishedAt = DateTimeOffset.Now, Status = isInterrupted?.Invoke() == true ? BackupStatus.Incomplete : BackupStatus.Cancelled };
        }
    }

    internal static RunRecord WithWarnings(RunRecord record, BackupWarnings warnings, CloudOnlySkip? cloudOnly) => record with
    {
        Status = BackupStatus.Warn,
        Message = record.CleanUp?.Status == BackupStatus.Failed ? string.Join(" · ", warnings.Summary, record.Message) : warnings.Summary,
        Warnings = warnings,
        CloudOnlySkipped = cloudOnly,
    };

    private BackupWarning[] WindowsWarnings() =>
    [
        new(Path.Combine(home, "Documents", "Outlook Files", "sam@example.com.pst"), "The process cannot access the file because it is being used by another process."),
        new(Path.Combine(home, "Documents", "My Music", "desktop.ini"), "Access is denied."),
    ];

    private BackupWarning[] LinuxWarnings() =>
    [
        new(Path.Combine(home, "Documents", "Taxes", "2025 return.pdf"), "permission denied"),
        new(Path.Combine(home, "Pictures", "Export", "IMG_2041.jpg"), "no such file or directory"),
    ];

    public async Task<IReadOnlyList<Snapshot>> SnapshotsAsync(AppConfig config, CancellationToken cancellation = default)
    {
        if (config.UsesS3) return s3Snapshots.ToList();
        if (MockServices.Fired(MockServices.SlowSnapshots))
        {
            await Task.Delay(TimeSpan.FromSeconds(8), cancellation);
        }

        if (MockServices.Fired(MockServices.SnapshotsFail)) throw new HttpRequestException("connect failed", new System.Net.Sockets.SocketException(10061));
        if (MockServices.Fired(MockServices.NoSnapshots)) return [];
        if (MockServices.Fired(MockServices.ManySnapshots))
        {
            snapshots.Clear();
            snapshots.AddRange(Enumerable.Range(1, 1500).Select(index => Snapshot(home, DateTimeOffset.Now.AddHours(-index), 1_000_000L * (index % 40))));
        }

        var expire = Path.Combine(Path.GetTempPath(), "FUTO Backups Mock", "expire");
        if (!File.Exists(expire)) return snapshots.ToList();
        File.Delete(expire);
        throw new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null);
    }

    public async Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(AppConfig config, string snapshotId, string path, CancellationToken cancellation = default)
    {
        await Task.Delay(300, cancellation);
        if (MockServices.Fired(MockServices.ListingFails)) throw new HttpRequestException("connect failed", new System.Net.Sockets.SocketException(10061));
        var random = new Random(path.GetHashCode(StringComparison.Ordinal));
        if (path.Count(character => character == '/') - home.Count(character => character == '/') > 4) return [];
        string[] folders = ["2024", "2025", "Archive", "Drafts", "Exports"];
        string[] files = ["Budget.xlsx", "Notes.md", "Photo 0412.jpg", "Report.pdf", "Scan.png", "Contract.docx"];
        var entries = folders.OrderBy(_ => random.Next()).Take(random.Next(0, 4))
            .Select(name => new SnapshotEntry(name, $"{path}/{name}", ResticNodeKind.Directory, null, DateTimeOffset.Now.AddDays(-random.Next(1, 300))))
            .Concat(files.OrderBy(_ => random.Next()).Take(random.Next(1, 6))
                .Select(name => new SnapshotEntry(name, $"{path}/{name}", ResticNodeKind.File, random.NextInt64(2_000, 40_000_000), DateTimeOffset.Now.AddDays(-random.Next(1, 400)))));
        return SnapshotListing.Sorted(entries);
    }

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<RestoreItem> items, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        SimulateRestoreAsync(items.Select(item => item.Target).ToList(), onActivity, cancellation);

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<SnapshotEntry> selection, string target, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        SimulateRestoreAsync([target], onActivity, cancellation);

    public Task<IReadOnlyList<RemoteRepository>> RepositoriesOfThisTypeAsync(AppConfig config, CancellationToken cancellation = default) =>
        Task.FromResult<IReadOnlyList<RemoteRepository>>([
            new RemoteRepository(RepositoryId, config.Host, MockServices.IsArmed(MockServices.WriteOnceRepository), null, "windows", 48_213_000_000, DateTimeOffset.Now.AddHours(-3)),
            new RemoteRepository("mock-laptop", "sam-laptop", false, null, "windows", 112_000_000_000, DateTimeOffset.Now.AddDays(-2)),
        ]);

    public Task<IReadOnlyList<RemoteRepository>> OtherRepositoriesAsync(AppConfig config, CancellationToken cancellation = default) =>
        Task.FromResult<IReadOnlyList<RemoteRepository>>([]);

    private string s3Name = Environment.MachineName;

    public Task<IReadOnlyList<RemoteRepository>> RepositoriesAsync(AppConfig config, CancellationToken cancellation = default) =>
        Task.FromResult<IReadOnlyList<RemoteRepository>>([
            new RemoteRepository(S3RepositoryId, s3Name, false, ConnectionType: desktop.ConnectionType),
            new RemoteRepository("mock-mac", "sam-mac", false, ConnectionType: "macos"),
        ]);

    public async Task CheckS3Async(S3Storage storage, string secretAccessKey, CancellationToken cancellation = default)
    {
        await Task.Delay(800, cancellation);
        if (storage.Bucket.Contains("missing", StringComparison.OrdinalIgnoreCase)) throw new S3Exception(S3Error.BucketNotFound, 404);
        if (secretAccessKey.Contains("wrong", StringComparison.OrdinalIgnoreCase)) throw new S3Exception(S3Error.AccessDenied, 403);
        if (storage.Endpoint.Contains("offline", StringComparison.OrdinalIgnoreCase)) throw new HttpRequestException(HttpRequestError.ConnectionError, "connect failed");
    }

    public async Task DeleteS3RepositoryAsync(AppConfig config, CancellationToken cancellation = default) => await Task.Delay(1500, cancellation);

    public Task<RemoteRepository> RenameS3RepositoryAsync(AppConfig config, string name, CancellationToken cancellation = default)
    {
        s3Name = name;
        return Task.FromResult(new RemoteRepository(config.RepositoryId ?? S3RepositoryId, name, false, ConnectionType: desktop.ConnectionType));
    }

    public Task<ExistingBackupUnlock> UnlockExistingRepositoryAsync(string repositoryId, string key, bool isStored, AppConfig config, CancellationToken cancellation = default) =>
        Task.FromResult(repositoryId is RepositoryId or S3RepositoryId ? ExistingBackupUnlock.Unlocked : ExistingBackupUnlock.WrongKey);

    public Task CheckKeyAsync(string key, IReadOnlyList<string> repositoryIds, AppConfig config, Action<string, StoredKeyCheck> onCheck, CancellationToken cancellation = default)
    {
        foreach (var id in repositoryIds) onCheck(id, id == RepositoryId ? StoredKeyCheck.Opens : StoredKeyCheck.DoesNotOpen);
        return Task.CompletedTask;
    }

    public async Task<KeyRotationOutcome> ChangeMasterKeyAsync(string input, AppConfig config, CancellationToken cancellation = default)
    {
        await Task.Delay(MockServices.Fired(MockServices.KeyChangeWaits) ? 12_000 : 2000, cancellation);
        if (MockServices.Fired(MockServices.KeyChangeFails)) throw new KeyRotationException(KeyRotationError.NewKeyRejected);
        ImportMasterKey(input);
        return ++keyChanges % 2 == 0 ? KeyRotationOutcome.OldKeyRemovalPending : KeyRotationOutcome.Complete;
    }

    public Task<ExistingBackupUnlock> AdoptCurrentKeyAsync(string earlierKey, AppConfig config, CancellationToken cancellation = default) =>
        Task.FromResult(RepositoryKeys.NormalizedMasterKey(earlierKey) is null ? ExistingBackupUnlock.WrongKey : ExistingBackupUnlock.Unlocked);

    public Task<bool> FinishPendingKeyRotationAsync(AppConfig config, CancellationToken cancellation = default) => Task.FromResult(false);

    public Task<long?> RepositorySizeAsync(AppConfig config, CancellationToken cancellation = default) => Task.FromResult<long?>(TotalBytes);

    public Task UpdateThrottleAsync(Throttle throttle)
    {
        if (!IsRunning) return Task.CompletedTask;
        liveThrottle = throttle;
        if (liveMeter is { } meter)
        {
            meter.Limit = throttle;
        }

        return Task.CompletedTask;
    }

    public Task ReportScheduleAsync(AppConfig config, TimeZoneInfo zone, CancellationToken cancellation = default) => Task.CompletedTask;

    private async Task<IReadOnlyList<string>> SimulateRestoreAsync(IReadOnlyList<string> targets, Action<EngineActivity> onActivity, CancellationToken cancellation)
    {
        if (++restores % 2 == 0)
        {
            throw new HttpRequestException("connect failed", new System.Net.Sockets.SocketException(10061));
        }

        for (var step = 0; step <= 20; step++)
        {
            await Task.Delay(500, cancellation);
            onActivity(new EngineActivity.Restoring(new RestoreStep(1, 1, "Documents", new RestoreProgress(step / 20.0, 400, step * 20, 2_000_000_000, step * 100_000_000L))));
        }

        foreach (var target in targets) Directory.CreateDirectory(target);

        return targets;
    }

    private static Snapshot Snapshot(string home, DateTimeOffset time, long? added, IReadOnlyList<string>? tags = null) => new(
        Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N")[..8], time,
        [Path.Combine(home, "Documents"), Path.Combine(home, "Pictures"), Path.Combine(home, "Desktop")],
        Environment.MachineName, tags ?? [], 182_340, TotalBytes, added);
}

internal sealed class MockSecretStore : ISecretStore
{
    private readonly ConcurrentDictionary<SecretKey, string> values = new();

    public string? Get(SecretKey key) => values.GetValueOrDefault(key);

    public void Set(SecretKey key, string value) => values[key] = value;

    public void Delete(SecretKey key)
    {
        if (MockServices.Fired(MockServices.ResetLeavesSecrets)) throw new IOException("The mock keyring refused to delete a secret");
        values.TryRemove(key, out _);
    }

    public string FailureMessage(Exception error) => error.Message;
}
