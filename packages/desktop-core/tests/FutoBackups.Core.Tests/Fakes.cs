using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests;

public sealed record RecordedRequest(HttpMethod Method, Uri Url, IReadOnlyDictionary<string, string> Headers, string? Body);

public sealed class FakeHttp : HttpMessageHandler
{
    private readonly Queue<Func<HttpResponseMessage>> responses = new();
    private readonly Lock gate = new();

    public List<RecordedRequest> Requests { get; } = [];

    public HttpClient Client() => new(this, disposeHandler: false);

    public FakeHttp Respond(int status, object? body = null)
    {
        var text = body is null ? string.Empty : body as string ?? JsonSerializer.Serialize(body);
        responses.Enqueue(() => new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(text, Encoding.UTF8, "application/json") });
        return this;
    }

    public FakeHttp Throw(Exception error)
    {
        responses.Enqueue(() => throw error);
        return this;
    }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var headers = request.Headers.Concat(request.Content?.Headers.AsEnumerable() ?? []).ToDictionary(header => header.Key, header => string.Join(", ", header.Value), StringComparer.OrdinalIgnoreCase);
        var body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
        Func<HttpResponseMessage> respond;
        lock (gate)
        {
            Requests.Add(new RecordedRequest(request.Method, request.RequestUri!, headers, body));
            respond = responses.Dequeue();
        }

        return respond();
    }
}

public sealed class FakeRestic : IResticExecuting
{
    private readonly Lock gate = new();

    public List<ResticInvocation> Invocations { get; } = [];

    public Func<ResticInvocation, Action<string>?, CancellationToken, Task<ResticResult>> Handler { get; set; } =
        (_, _, _) => Task.FromResult(new ResticResult(0, string.Empty, string.Empty));

    public async Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default)
    {
        lock (gate)
        {
            Invocations.Add(invocation);
        }

        cancellation.ThrowIfCancellationRequested();
        return await Handler(invocation, onLine, cancellation);
    }

    public IEnumerable<string> Commands => Invocations.Select(invocation => invocation.Arguments[0]);
}

public sealed class FakeProxy : IResticProxyLaunching, IResticProxyHandle
{
    public int Started { get; private set; }

    public int Stopped { get; private set; }

    public string Address => "127.0.0.1:50000";

    public long UploadedBytes { get; set; }

    public bool LaunchesSeparateHandles { get; set; }

    public List<FakeProxy> Launched { get; } = [];

    public List<Throttle> StartThrottles { get; } = [];

    public Task<IResticProxyHandle> StartAsync(Uri apiRoot, Throttle throttle, CancellationToken cancellation = default)
    {
        Started++;
        StartThrottles.Add(throttle);
        if (!LaunchesSeparateHandles) return Task.FromResult<IResticProxyHandle>(this);
        var handle = new FakeProxy();
        Launched.Add(handle);
        return Task.FromResult<IResticProxyHandle>(handle);
    }

    public List<Throttle> Throttles { get; } = [];

    public Func<Throttle, Task>? Writing { get; set; }

    public async Task SetThrottleAsync(Throttle throttle)
    {
        if (Writing is { } writing)
        {
            await writing(throttle);
        }

        Throttles.Add(throttle);
    }

    public Task NetworkChangedAsync() => Task.CompletedTask;

    public ValueTask DisposeAsync()
    {
        Stopped++;
        return ValueTask.CompletedTask;
    }
}

public sealed class FakeApi : IYuccaRepositoryApi
{
    public List<string> Calls { get; } = [];

    public List<RemoteRepository> Repositories { get; } = [];

    public List<StructuredLog> Logs { get; } = [];

    public Func<CancellationToken, Task<IReadOnlyList<RemoteRepository>>>? Listing { get; set; }

    public int Listings { get; private set; }

    public Exception? ListingFailure { get; set; }

    public string? CreatedSiteCode { get; set; }

    public Task<IReadOnlyList<RemoteRepository>> ListRepositoriesAsync(CancellationToken cancellation = default)
    {
        Listings++;
        if (Listing is { } listing) return listing(cancellation);
        return ListingFailure is { } failure ? Task.FromException<IReadOnlyList<RemoteRepository>>(failure) : Task.FromResult<IReadOnlyList<RemoteRepository>>(Repositories);
    }

    public Task<RemoteRepository> CreateRepositoryAsync(string name, CancellationToken cancellation = default)
    {
        Calls.Add($"create {name}");
        return Task.FromResult(new RemoteRepository("repo-1", name, false, ConnectionType: "windows", SiteCode: CreatedSiteCode));
    }

    public List<string> ReportedRepositories { get; } = [];

    public Task SubmitBackupStartAsync(string repositoryId, CancellationToken cancellation = default)
    {
        ReportedRepositories.Add(repositoryId);
        Calls.Add("start");
        return Task.CompletedTask;
    }

    public Task SubmitBackupEndAsync(string repositoryId, BackupStatus status, long durationMs, CancellationToken cancellation = default)
    {
        ReportedRepositories.Add(repositoryId);
        Calls.Add($"end {status}");
        return Task.CompletedTask;
    }

    public Task SubmitRepositorySizeAsync(string repositoryId, long sizeBytes, CancellationToken cancellation = default)
    {
        ReportedRepositories.Add(repositoryId);
        Calls.Add($"size {sizeBytes}");
        return Task.CompletedTask;
    }

    public Task SubmitStructuredLogAsync(StructuredLog log, CancellationToken cancellation = default)
    {
        Logs.Add(log);
        return Task.CompletedTask;
    }

    public List<(string RepositoryId, ScheduleReport Report)> Schedules { get; } = [];

    public bool FailSchedules { get; set; }

    public TaskCompletionSource? HoldSchedules { get; set; }

    public async Task ReportScheduleAsync(string repositoryId, ScheduleReport report, CancellationToken cancellation = default)
    {
        if (HoldSchedules is { } hold) await hold.Task;
        if (FailSchedules) throw new HttpRequestException("unreachable");
        Schedules.Add((repositoryId, report));
    }
}

public sealed class FakeS3 : IS3Storage
{
    public List<string> Calls { get; } = [];

    public List<S3Repository> Repositories { get; } = [];

    public Exception? Failure { get; set; }

    public Task CheckAsync(CancellationToken cancellation = default)
    {
        Calls.Add("check");
        return Failure is { } failure ? Task.FromException(failure) : Task.CompletedTask;
    }

    public Task<IReadOnlyList<S3Repository>> ListRepositoriesAsync(CancellationToken cancellation = default)
    {
        Calls.Add("list");
        return Task.FromResult<IReadOnlyList<S3Repository>>(Repositories);
    }

    public Task WriteMetadataAsync(string repositoryId, string name, string connectionType, CancellationToken cancellation = default)
    {
        Calls.Add($"metadata {repositoryId} {name} {connectionType}");
        return Task.CompletedTask;
    }

    public Task DeleteRepositoryAsync(string repositoryId, CancellationToken cancellation = default)
    {
        Calls.Add($"delete {repositoryId}");
        return Task.CompletedTask;
    }
}

public sealed class EngineFixture
{
    public static readonly S3Storage S3Storage = new("https://s3.example.com", "eu-central-1", "bucket", "backups", "AKIDEXAMPLE");

    public const string MasterKey = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    public FakeRestic Restic { get; } = new();

    public FakeProxy Proxy { get; } = new();

    public FakeApi Api { get; } = new();

    public FakeS3 S3 { get; } = new();

    public List<(S3Storage Storage, string Secret)> S3Clients { get; } = [];

    public List<string> ApiTokens { get; } = [];

    public InMemorySecretStore Secrets { get; } = new(new() { [SecretKey.AccessToken] = "token", [SecretKey.MasterKey] = MasterKey });

    public BackupEngine Engine { get; }

    public EngineFixture(string? temporaryDirectory = null, DesktopPlatform? platform = null, Func<EngineEnvironment, EngineEnvironment>? configure = null)
    {
        var environment = new EngineEnvironment(
            Secrets,
            (_, _) => Task.FromResult(new ServerInfo(new Uri("https://api.example/"), 16, "8")),
            (_, token) =>
            {
                ApiTokens.Add(token);
                return Api;
            },
            Restic,
            Proxy,
            Path.GetTempPath(),
            4,
            () => DateTimeOffset.Parse("2026-11-25T12:00:00Z", CultureInfo.InvariantCulture))
        {
            Platform = platform ?? DesktopPlatform.Windows,
            WatchNetworkChanges = _ => new NoWatch(),
            UploadTickInterval = TimeSpan.FromMilliseconds(10),
            MakeS3 = (storage, secret) =>
            {
                S3Clients.Add((storage, secret));
                return S3;
            },
            NewRepositoryId = () => "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b",
            TimeZone = TimeZoneInfo.Utc,
        };
        Engine = new BackupEngine(configure?.Invoke(environment) ?? environment)
        {
            TemporaryDirectory = temporaryDirectory ?? Path.GetTempPath(),
        };
    }

    public static AppConfig Config => AppConfig.Defaults("test-pc", @"C:\Users\test", DesktopPlatform.Windows) with
    {
        RepositoryId = "repo-1",
        Folders = [@"C:\Users\test\Documents"],
        TelemetryConsentedAt = DateTimeOffset.Parse("2026-11-01T00:00:00Z", CultureInfo.InvariantCulture),
    };

    public const string S3RepositoryId = "s3-repo";

    public static AppConfig S3Only => Config with { RepositoryId = null, S3 = S3Storage, S3Repository = new DestinationState("repo-1") };

    public static AppConfig S3Config => S3Only.For(BackupDestination.S3);

    public static AppConfig Both => Config with { S3 = S3Storage, S3Repository = new DestinationState(S3RepositoryId) };

    public void UseS3()
    {
        Secrets.Delete(SecretKey.AccessToken);
        Secrets.Set(SecretKey.S3SecretAccessKey, "s3-secret");
    }

    private sealed class NoWatch : IDisposable
    {
        public void Dispose()
        {
        }
    }
}

internal static class SingleDestinationBackups
{
    public static Task<RunRecord> BackupAsync(this BackupEngine engine, AppConfig config, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        engine.BackupAsync(config, onActivity, support, null, cancellation);

    public static async Task<RunRecord> BackupAsync(this BackupEngine engine, AppConfig config, Action<EngineActivity> onActivity, ISupportLogSink? support, Func<bool>? isInterrupted, CancellationToken cancellation)
    {
        var run = await engine.BackupAsync(config, (_, activity) =>
        {
            if (activity is not EngineActivity.Done)
            {
                onActivity(activity);
            }
        }, support, isInterrupted, cancellation);
        return run.Combined;
    }
}
