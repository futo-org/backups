using System.Runtime.InteropServices;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.S3;

public sealed class S3CompatibilityTests : IDisposable
{
    private const string NotConfigured = "not configured";
    private const string Invalid = "invalid";
    private const int PageSize = 2;

    private static readonly Lazy<(IReadOnlyList<S3CompatTarget>? Targets, Exception? Problem)> Configuration = new(() =>
    {
        try
        {
            return (S3CompatTarget.Configured(Environment.GetEnvironmentVariable(S3CompatTarget.Variable)), null);
        }
        catch (InvalidOperationException problem)
        {
            return (null, problem);
        }
    });

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    private readonly string root = Directory.CreateTempSubdirectory("futo-s3-compat-").FullName;

    public static TheoryData<string> Targets()
    {
        var (targets, problem) = Configuration.Value;
        if (problem is not null) return [Invalid];
        return targets is null ? [NotConfigured] : [.. targets.Select(target => target.Name)];
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(root, true);
        }
        catch (IOException)
        {
        }
    }

    private static S3CompatTarget Target(string name)
    {
        var (targets, problem) = Configuration.Value;
        if (problem is not null) throw problem;
        Assert.SkipWhen(targets is null, $"Set {S3CompatTarget.Variable} to run against real S3-compatible servers.");
        return targets!.Single(target => target.Name == name);
    }

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    private static HttpClient HttpFor(S3CompatTarget target) => target.InsecureTls ? S3Http.Unverified : Http;

    private static S3Storage Storage(S3CompatTarget target, string bucket, string prefix = "nested/backups") =>
        S3Storage.Create(target.Endpoint, target.Region ?? string.Empty, bucket, prefix, target.AccessKeyId, target.InsecureTls);

    private static AppConfig Config(S3Storage storage, string? repositoryId = null) =>
        (AppConfig.Defaults("compat-pc", Path.GetTempPath()) with { S3 = storage, S3Repository = new DestinationState(repositoryId) }).For(BackupDestination.S3);

    private BackupEngine Engine(S3CompatTarget target, IResticExecuting? restic = null) => Engine(
        target,
        restic ?? new FakeRestic(),
        new InMemorySecretStore(new() { [SecretKey.S3SecretAccessKey] = target.SecretAccessKey, [SecretKey.MasterKey] = EngineFixture.MasterKey }),
        (_, _) => Task.FromException<ServerInfo>(new InvalidOperationException("S3 storage never discovers a FUTO server.")),
        (_, _) => throw new InvalidOperationException("S3 storage never calls the FUTO API."),
        new FakeProxy());

    private BackupEngine Engine(
        S3CompatTarget target,
        IResticExecuting restic,
        ISecretStore secrets,
        Func<Uri, CancellationToken, Task<ServerInfo>> discover,
        Func<Uri, string, IYuccaRepositoryApi> makeApi,
        FakeProxy proxy) => new(new EngineEnvironment(
        secrets,
        discover,
        makeApi,
        restic,
        proxy,
        Path.Combine(root, "cache"),
        Environment.ProcessorCount,
        () => DateTimeOffset.UtcNow)
        {
            WatchNetworkChanges = _ => new NoWatch(),
            MakeS3 = (storage, secret) => new S3Client(storage, secret, S3Http.For(storage, Http), () => DateTimeOffset.UtcNow, PageSize),
            TimeZone = TimeZoneInfo.Utc,
        })
        {
            TemporaryDirectory = root,
        };

    private static string? ResticExecutable()
    {
        if (OperatingSystem.IsWindows())
        {
            var arch = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "arm64" : "x64";
            var helper = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "build", "helpers", arch, "restic.exe"));
            return File.Exists(helper) ? helper : null;
        }

        return (Environment.GetEnvironmentVariable("PATH") ?? string.Empty)
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(directory => Path.Combine(directory, "restic"))
            .FirstOrDefault(File.Exists);
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task TheSettingsCheckTellsWorkingRejectedAndMissingBucketsApart(string name)
    {
        var target = Target(name);
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var engine = Engine(target);
        var storage = Storage(target, bucket.Name);

        await engine.CheckS3Async(storage, target.SecretAccessKey, Cancellation);
        var rejected = await Assert.ThrowsAsync<S3Exception>(() => engine.CheckS3Async(storage, "not-the-secret", Cancellation));
        var missing = await Assert.ThrowsAsync<S3Exception>(() => engine.CheckS3Async(storage with { Bucket = bucket.Name + "-missing" }, target.SecretAccessKey, Cancellation));

        Assert.Equal((S3Error.AccessDenied, 403), (rejected.Error, rejected.Status));
        Assert.Equal((S3Error.BucketNotFound, 404), (missing.Error, missing.Status));
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task TheSettingsCheckExplainsACertificateItCannotVerify(string name)
    {
        var target = Target(name);
        Assert.SkipUnless(target.InsecureTls, "Only a target with insecureTls serves a certificate the check cannot verify.");
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var engine = Engine(target);
        var storage = Storage(target, bucket.Name);

        await engine.CheckS3Async(storage, target.SecretAccessKey, Cancellation);
        var refused = await Assert.ThrowsAsync<HttpRequestException>(() => engine.CheckS3Async(storage with { InsecureTls = false }, target.SecretAccessKey, Cancellation));

        Assert.Equal(Text.S3CertificateUnverified, ErrorMessage.S3CheckText(refused, storage.HostDisplayName));
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task ListingFindsEveryRepositoryAcrossPagesAndOffersOnlyWindowsOnes(string name)
    {
        var target = Target(name);
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name);
        var client = new S3Client(storage, target.SecretAccessKey, S3Http.For(storage, Http), () => DateTimeOffset.UtcNow, PageSize);
        foreach (var (id, host) in new[] { ("desk", "Desk PC"), ("laptop", "compat-pc"), ("tower", "Tower") })
        {
            await client.WriteMetadataAsync(id, host, YuccaClient.ConnectionType, Cancellation);
            await bucket.PutAsync(storage.RepositoryPrefix(id) + "config", "restic", Cancellation);
        }

        await bucket.PutAsync(storage.MetadataKey("8c4d0e2a-sdk"), """{"name":"Immich","connectionType":"standalone"}""", Cancellation);
        await bucket.PutAsync(storage.RepositoryPrefix("8c4d0e2a-sdk") + "config", "restic", Cancellation);
        await bucket.PutAsync(storage.MetadataKey("mac"), """{"name":"MacBook","connectionType":"macos"}""", Cancellation);
        await bucket.PutAsync(storage.RepositoryPrefix("unnamed") + "config", "restic", Cancellation);
        await bucket.PutAsync(storage.ListPrefix + "loose-object", "x", Cancellation);
        await bucket.PutAsync($"{storage.Prefix}-sibling/elsewhere/{S3Storage.MetadataFile}", """{"name":"Elsewhere","connectionType":"windows"}""", Cancellation);
        var engine = Engine(target);

        var all = await engine.RepositoriesAsync(Config(storage), Cancellation);
        var offered = await engine.WindowsRepositoriesAsync(Config(storage), Cancellation);

        Assert.Equal(
            [("8c4d0e2a-sdk", "Immich", "standalone"), ("desk", "Desk PC", "windows"), ("laptop", "compat-pc", "windows"), ("mac", "MacBook", "macos"), ("tower", "Tower", "windows"), ("unnamed", "unnamed", null)],
            all.Select(repository => (repository.Id, repository.Name, repository.ConnectionType)).OrderBy(repository => repository.Id, StringComparer.Ordinal));
        Assert.Equal(["laptop", "desk", "tower"], offered.Select(repository => repository.Id));
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task RenamingKeepsMetadataAnotherClientWrote(string name)
    {
        var target = Target(name);
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name);
        await bucket.PutAsync(storage.MetadataKey("shared"), """{"name":"Old","connectionType":"windows","addedByAnotherClient":true,"nested":{"a":1}}""", Cancellation);

        await Engine(target).RenameS3RepositoryAsync(Config(storage, "shared"), "New", Cancellation);

        var written = JsonElement.Parse((await bucket.GetAsync(storage.MetadataKey("shared"), Cancellation))!);
        Assert.Equal("New", written.GetProperty("name").GetString());
        Assert.Equal("windows", written.GetProperty("connectionType").GetString());
        Assert.True(written.GetProperty("addedByAnotherClient").GetBoolean());
        Assert.Equal(1, written.GetProperty("nested").GetProperty("a").GetInt32());
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task DeletingABackupRemovesEveryPageOfItAndLeavesItsNeighbours(string name)
    {
        var target = Target(name);
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name);
        var doomed = Enumerable.Range(0, 7).Select(index => $"{storage.RepositoryPrefix("doomed")}data/{index:00}").Append(storage.MetadataKey("doomed")).ToList();
        foreach (var key in doomed.Append(storage.RepositoryPrefix("doomed-x") + "config").Append(storage.ListPrefix + "doomed.txt"))
        {
            await bucket.PutAsync(key, "x", Cancellation);
        }

        await Engine(target).DeleteS3RepositoryAsync(Config(storage, "doomed"), Cancellation);

        Assert.Empty(await bucket.KeysAsync(storage.RepositoryPrefix("doomed"), Cancellation));
        Assert.Equal([storage.RepositoryPrefix("doomed-x") + "config"], await bucket.KeysAsync(storage.RepositoryPrefix("doomed-x"), Cancellation));
        Assert.Equal([storage.ListPrefix + "doomed.txt"], await bucket.KeysAsync(storage.ListPrefix + "doomed.", Cancellation));
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task RepositoriesCanLiveAtTheBucketRoot(string name)
    {
        var target = Target(name);
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name, string.Empty);
        var client = new S3Client(storage, target.SecretAccessKey, S3Http.For(storage, Http), () => DateTimeOffset.UtcNow, PageSize);
        await client.WriteMetadataAsync("root-pc", "compat-pc", YuccaClient.ConnectionType, Cancellation);
        await bucket.PutAsync(storage.MetadataKey("root-mac"), """{"name":"MacBook","connectionType":"macos"}""", Cancellation);
        await bucket.PutAsync("readme.txt", "x", Cancellation);
        var engine = Engine(target);

        await engine.CheckS3Async(storage, target.SecretAccessKey, Cancellation);
        var all = await engine.RepositoriesAsync(Config(storage), Cancellation);
        var offered = await engine.WindowsRepositoriesAsync(Config(storage), Cancellation);
        await engine.DeleteS3RepositoryAsync(Config(storage, "root-pc"), Cancellation);

        Assert.Equal(["root-mac", "root-pc"], all.Select(repository => repository.Id).Order(StringComparer.Ordinal));
        Assert.Equal("root-pc", Assert.Single(offered).Id);
        Assert.Equal(["readme.txt", storage.MetadataKey("root-mac")], await bucket.KeysAsync(string.Empty, Cancellation));
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task ResticBacksUpListsAndRestoresThroughTheBucket(string name)
    {
        var target = Target(name);
        var executable = ResticExecutable();
        Assert.SkipWhen(executable is null, "Build the test project on Windows, or put restic on PATH elsewhere, to run restic against the bucket.");
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name);
        var engine = Engine(target, new ResticRunner(executable!));
        var source = Path.Combine(root, "Source Folder");
        Directory.CreateDirectory(Path.Combine(source, "Albums"));
        await File.WriteAllTextAsync(Path.Combine(source, "Albums", "summer.txt"), "sunny", Cancellation);
        await File.WriteAllTextAsync(Path.Combine(source, "notes.txt"), "hello", Cancellation);

        var repositoryId = await engine.EnsureRepositoryAsync(Config(storage), Cancellation);
        var config = Config(storage, repositoryId) with { Folders = [source] };
        var record = (await engine.BackupAsync(config, (_, _) => { }, cancellation: Cancellation)).Combined;
        var snapshot = Assert.Single(await engine.SnapshotsAsync(config, Cancellation));
        var destination = Path.Combine(root, "Restored");
        var restored = await engine.RestoreAsync(config, snapshot.Id, [new RestoreItem(ResticTreePath.FromLocal(source), destination)], _ => { }, cancellation: Cancellation);
        var offered = Assert.Single(await engine.WindowsRepositoriesAsync(config, Cancellation));
        await engine.DeleteS3RepositoryAsync(config, Cancellation);
        var left = await bucket.KeysAsync(storage.RepositoryPrefix(repositoryId), Cancellation);
        var offeredAfterDeleting = await engine.WindowsRepositoriesAsync(config, Cancellation);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(record.SnapshotId, snapshot.Id);
        Assert.Equal("compat-pc", snapshot.Hostname);
        Assert.Equal([destination], restored);
        Assert.Equal("sunny", await File.ReadAllTextAsync(Path.Combine(destination, "Albums", "summer.txt"), Cancellation));
        Assert.Equal("hello", await File.ReadAllTextAsync(Path.Combine(destination, "notes.txt"), Cancellation));
        Assert.Equal((repositoryId, "compat-pc"), (offered.Id, offered.Name));
        Assert.Empty(left);
        Assert.Empty(offeredAfterDeleting);
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task OneRunBacksUpToFutoAndTheBucketAtOnce(string name)
    {
        var target = Target(name);
        var executable = ResticExecutable();
        Assert.SkipWhen(executable is null, "Build the test project on Windows, or put restic on PATH elsewhere, to run restic against the bucket.");
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name);
        var api = new FakeApi();
        var proxy = new FakeProxy();
        var restic = new SplitRestic(new ResticRunner(executable!));
        var secrets = new InMemorySecretStore(new() { [SecretKey.S3SecretAccessKey] = target.SecretAccessKey, [SecretKey.MasterKey] = EngineFixture.MasterKey, [SecretKey.AccessToken] = "token" });
        var engine = Engine(target, restic, secrets, (_, _) => Task.FromResult(new ServerInfo(new Uri("https://api.example/"), 16, "8")), (_, _) => api, proxy);
        var source = Path.Combine(root, "Both");
        Directory.CreateDirectory(source);
        await File.WriteAllTextAsync(Path.Combine(source, "notes.txt"), "twice", Cancellation);

        var s3RepositoryId = await engine.EnsureRepositoryAsync(Config(storage), Cancellation);
        var config = AppConfig.Defaults("compat-pc", Path.GetTempPath()) with
        {
            RepositoryId = "futo-repo",
            S3 = storage,
            S3Repository = new DestinationState(s3RepositoryId),
            Folders = [source],
            Throttle = new Throttle(1024 * 1024),
            TelemetryConsentedAt = DateTimeOffset.UtcNow,
            DestinationOrder = DestinationOrder.Together,
        };
        var run = await engine.BackupAsync(config, (_, _) => { }, cancellation: Cancellation);
        await engine.FlushOutboxAsync();
        var snapshot = Assert.Single(await engine.SnapshotsAsync(config.For(BackupDestination.S3), Cancellation));
        var s3Backup = restic.S3Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        await engine.DeleteS3RepositoryAsync(config.For(BackupDestination.S3), Cancellation);

        Assert.True(restic.FutoSawS3Running);
        Assert.Equal(BackupStatus.Complete, run.For(BackupDestination.Futo)?.Status);
        Assert.Equal(BackupStatus.Complete, run.For(BackupDestination.S3)?.Status);
        Assert.Equal(run.For(BackupDestination.S3)?.SnapshotId, snapshot.Id);
        Assert.Equal("futo-snapshot", run.For(BackupDestination.Futo)?.SnapshotId);
        Assert.Equal("512", s3Backup.Arguments[s3Backup.Arguments.ToList().IndexOf("--limit-upload") + 1]);
        Assert.Equal([new Throttle(512 * 1024)], proxy.StartThrottles);
        Assert.NotEmpty(api.ReportedRepositories);
        Assert.All(api.ReportedRepositories, id => Assert.Equal("futo-repo", id));
        Assert.DoesNotContain(s3RepositoryId, JsonSerializer.Serialize(api.Logs), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(Targets))]
    public async Task OneRunBacksUpToFutoThenTheBucket(string name)
    {
        var target = Target(name);
        var executable = ResticExecutable();
        Assert.SkipWhen(executable is null, "Build the test project on Windows, or put restic on PATH elsewhere, to run restic against the bucket.");
        await using var bucket = await S3CompatBucket.CreateAsync(target, HttpFor(target), Cancellation);
        var storage = Storage(target, bucket.Name);
        var api = new FakeApi();
        var proxy = new FakeProxy();
        var restic = new SequenceRestic(new ResticRunner(executable!));
        var secrets = new InMemorySecretStore(new() { [SecretKey.S3SecretAccessKey] = target.SecretAccessKey, [SecretKey.MasterKey] = EngineFixture.MasterKey, [SecretKey.AccessToken] = "token" });
        var engine = Engine(target, restic, secrets, (_, _) => Task.FromResult(new ServerInfo(new Uri("https://api.example/"), 16, "8")), (_, _) => api, proxy);
        var source = Path.Combine(root, "One After Another");
        Directory.CreateDirectory(source);
        await File.WriteAllTextAsync(Path.Combine(source, "notes.txt"), "in turn", Cancellation);

        var s3RepositoryId = await engine.EnsureRepositoryAsync(Config(storage), Cancellation);
        var config = AppConfig.Defaults("compat-pc", Path.GetTempPath()) with
        {
            RepositoryId = "futo-repo",
            S3 = storage,
            S3Repository = new DestinationState(s3RepositoryId),
            Folders = [source],
            Throttle = new Throttle(1024 * 1024),
            TelemetryConsentedAt = DateTimeOffset.UtcNow,
        };
        var waiting = new List<BackupDestination>();
        var run = await engine.BackupAsync(config, (destination, activity) =>
        {
            if (activity is EngineActivity.Waiting)
            {
                waiting.Add(destination);
            }
        }, cancellation: Cancellation);
        await engine.FlushOutboxAsync();
        var snapshot = Assert.Single(await engine.SnapshotsAsync(config.For(BackupDestination.S3), Cancellation));
        var s3Backup = restic.S3Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        await engine.DeleteS3RepositoryAsync(config.For(BackupDestination.S3), Cancellation);

        Assert.Equal(["futo backup started", "futo backup finished", "s3 backup started", "s3 backup finished"], restic.Backups);
        Assert.Equal([BackupDestination.S3], waiting);
        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], run.Destinations.Select(result => result.Destination));
        Assert.Equal(BackupStatus.Complete, run.For(BackupDestination.Futo)?.Status);
        Assert.Equal(BackupStatus.Complete, run.For(BackupDestination.S3)?.Status);
        Assert.Equal(run.For(BackupDestination.S3)?.SnapshotId, snapshot.Id);
        Assert.Equal("1024", s3Backup.Arguments[s3Backup.Arguments.ToList().IndexOf("--limit-upload") + 1]);
        Assert.Equal([new Throttle(1024 * 1024)], proxy.StartThrottles);
        Assert.NotEmpty(api.ReportedRepositories);
        Assert.All(api.ReportedRepositories, id => Assert.Equal("futo-repo", id));
        Assert.DoesNotContain(s3RepositoryId, JsonSerializer.Serialize(api.Logs), StringComparison.Ordinal);
    }

    private sealed class SequenceRestic(IResticExecuting s3) : IResticExecuting
    {
        private readonly Lock gate = new();

        public List<ResticInvocation> S3Invocations { get; } = [];

        public List<string> Backups { get; } = [];

        private void Record(string entry)
        {
            lock (gate)
            {
                Backups.Add(entry);
            }
        }

        public async Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default)
        {
            var isFuto = invocation.Environment.TryGetValue("RESTIC_REPOSITORY", out var repository) && !repository.StartsWith("s3:", StringComparison.Ordinal);
            var isBackup = invocation.Arguments[0] == "backup";
            if (!isFuto)
            {
                lock (gate)
                {
                    S3Invocations.Add(invocation);
                }

                if (isBackup) Record("s3 backup started");
                var result = await s3.RunAsync(invocation, onLine, cancellation);
                if (isBackup) Record("s3 backup finished");
                return result;
            }

            switch (invocation.Arguments[0])
            {
                case "backup":
                    Record("futo backup started");
                    await Task.Delay(TimeSpan.FromMilliseconds(500), cancellation);
                    onLine?.Invoke("""{"message_type":"summary","files_new":1,"data_added":5,"total_files_processed":1,"total_bytes_processed":5,"snapshot_id":"futo-snapshot"}""");
                    Record("futo backup finished");
                    return new ResticResult(0, string.Empty, string.Empty);
                case "stats":
                    return new ResticResult(0, """{"total_size":5}""", string.Empty);
                default:
                    return new ResticResult(0, string.Empty, string.Empty);
            }
        }
    }

    private sealed class SplitRestic(IResticExecuting s3) : IResticExecuting
    {
        private static readonly TimeSpan HandshakeTimeout = TimeSpan.FromSeconds(60);
        private readonly TaskCompletionSource s3BackupEntered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource futoBackupEntered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly Lock gate = new();

        public List<ResticInvocation> S3Invocations { get; } = [];

        public bool FutoSawS3Running { get; private set; }

        public async Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default)
        {
            var isFuto = invocation.Environment.TryGetValue("RESTIC_REPOSITORY", out var repository) && !repository.StartsWith("s3:", StringComparison.Ordinal);
            if (!isFuto)
            {
                lock (gate)
                {
                    S3Invocations.Add(invocation);
                }

                if (invocation.Arguments[0] == "backup")
                {
                    s3BackupEntered.TrySetResult();
                    await futoBackupEntered.Task.WaitAsync(HandshakeTimeout, cancellation);
                }

                return await s3.RunAsync(invocation, onLine, cancellation);
            }

            switch (invocation.Arguments[0])
            {
                case "backup":
                    futoBackupEntered.TrySetResult();
                    await s3BackupEntered.Task.WaitAsync(HandshakeTimeout, cancellation);
                    FutoSawS3Running = true;
                    onLine?.Invoke("""{"message_type":"summary","files_new":1,"data_added":5,"total_files_processed":1,"total_bytes_processed":5,"snapshot_id":"futo-snapshot"}""");
                    return new ResticResult(0, string.Empty, string.Empty);
                case "stats":
                    return new ResticResult(0, """{"total_size":5}""", string.Empty);
                default:
                    return new ResticResult(0, string.Empty, string.Empty);
            }
        }
    }

    private sealed class NoWatch : IDisposable
    {
        public void Dispose()
        {
        }
    }
}
