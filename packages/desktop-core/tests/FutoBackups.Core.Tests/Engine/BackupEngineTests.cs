using System.Collections.Concurrent;
using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Engine;

public class BackupEngineTests
{
    private static readonly string Progress = """{"message_type":"status","percent_done":0.5,"total_bytes":10,"bytes_done":5}""";

    private static readonly string Summary = """{"message_type":"summary","files_new":3,"data_added":1200,"total_files_processed":10,"total_bytes_processed":5000,"snapshot_id":"abc123"}""";

    private static readonly ServerInfo PlacedServer = new(new Uri("https://api.example/"), 16, "16")
    {
        Sites =
        [
            new ServerSite("father", new ServerConfigOverrides(32, "cores + 1"), [
                new ServerCluster("ceph-1", new ServerConfigOverrides()),
                new ServerCluster("ceph-2", new ServerConfigOverrides(64, "cores * 3")),
            ]),
        ],
    };

    private static readonly ServerInfo ReplacedServer = PlacedServer with
    {
        Sites = [new ServerSite("father", new ServerConfigOverrides(), [new ServerCluster("ceph-2", new ServerConfigOverrides(32, "cores + 1"))])],
    };

    private static Task<ResticResult> Result(int code, string stdout = "", string stderr = "") => Task.FromResult(new ResticResult(code, stdout, stderr));

    private static Func<ResticInvocation, Action<string>?, CancellationToken, Task<ResticResult>> BackingUpWith(string version) => (invocation, onLine, _) =>
    {
        switch (invocation.Arguments[0])
        {
            case "version":
                return Result(0, $$"""{"message_type":"version","version":"{{version}}"}""");
            case "backup":
                onLine!(Summary);
                return Result(0);
            default:
                return Result(0);
        }
    };

    private static EngineFixture PlacedFixture(string? site, string? cluster)
    {
        var fixture = new EngineFixture(configure: environment => environment with { Discover = (_, _) => Task.FromResult(PlacedServer) });
        fixture.Api.Repositories.Add(new RemoteRepository("repo-1", "test-pc", false, SiteCode: site, StorageClusterCode: cluster));
        return fixture;
    }

    [Fact]
    public async Task ACompleteBackupPrunesReportsSizeAndRecordsTheSummary()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            switch (invocation.Arguments[0])
            {
                case "backup":
                    onLine!("""{"message_type":"status","percent_done":0.5,"total_bytes":10,"bytes_done":5}""");
                    onLine(Summary);
                    return Result(0);
                case "stats":
                    return Result(0, """{"total_size":4242}""");
                default:
                    return Result(0);
            }
        };
        var activities = new List<EngineActivity>();
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, activities.Add, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal(3, record.FilesNew);
        Assert.Equal(["version", "unlock", "backup", "forget", "stats"], fixture.Restic.Commands);
        Assert.IsType<EngineActivity.Preparing>(activities[0]);
        Assert.Contains(activities, activity => activity is EngineActivity.BackingUp);
        Assert.Contains(activities, activity => activity is EngineActivity.Pruning);
        Assert.Equal(["start", "size 4242", "end Complete"], fixture.Api.Calls);
        Assert.Equal(fixture.Proxy.Started, fixture.Proxy.Stopped);
    }

    [Fact]
    public async Task WithoutTelemetryConsentNoBackupMetricsAreSent()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Summary);
            }

            return Result(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : "");
        };

        await fixture.Engine.BackupAsync(EngineFixture.Config with { TelemetryConsentedAt = null }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Empty(fixture.Api.Calls);
        Assert.Empty(fixture.Api.Logs);
    }

    [Fact]
    public async Task AnUploadLimitChangedDuringABackupReachesTheRunningProxy()
    {
        var fixture = new EngineFixture();
        var limited = new Throttle(512 * 1024);
        fixture.Restic.Handler = async (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                await fixture.Engine.UpdateThrottleAsync(limited);
                onLine!(Summary);
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.UpdateThrottleAsync(Throttle.Unthrottled);

        Assert.Equal([limited], fixture.Proxy.Throttles);
    }

    [Fact]
    public async Task TheUploadSpeedFollowsALimitChangedDuringABackup()
    {
        var fixture = new EngineFixture();
        var limited = new Throttle(512 * 1024);
        var limits = new ConcurrentQueue<Throttle?>();
        fixture.Restic.Handler = async (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Progress);
                await fixture.Engine.UpdateThrottleAsync(limited);
                onLine(Progress);
                onLine(Summary);
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        await fixture.Engine.BackupAsync(EngineFixture.Config, activity =>
        {
            if (activity is EngineActivity.BackingUp backingUp)
            {
                limits.Enqueue(backingUp.Speed.Throttle);
            }
        }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(Throttle.Unthrottled, limits.First());
        Assert.Contains(limited, limits);
    }

    [Fact]
    public async Task AnUploadLimitChangedWhileTheBackupStartsReachesTheProxyAndTheSpeed()
    {
        var discovered = new TaskCompletionSource<ServerInfo>(TaskCreationOptions.RunContinuationsAsynchronously);
        var fixture = new EngineFixture(configure: environment => environment with { Discover = (_, _) => discovered.Task });
        var limited = new Throttle(512 * 1024);
        var limits = new ConcurrentQueue<Throttle?>();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Progress);
                onLine(Summary);
            }

            return Result(0);
        };

        var backup = fixture.Engine.BackupAsync(EngineFixture.Config, activity =>
        {
            if (activity is EngineActivity.BackingUp backingUp)
            {
                limits.Enqueue(backingUp.Speed.Throttle);
            }
        }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.UpdateThrottleAsync(limited);
        discovered.SetResult(new ServerInfo(new Uri("https://api.example/"), 16, "8"));
        await backup;

        Assert.Equal([limited], fixture.Proxy.Throttles);
        Assert.NotEmpty(limits);
        Assert.All(limits, limit => Assert.Equal(limited, limit));
    }

    [Fact]
    public async Task ALimitChangedWhileTheStartingLimitIsStillBeingSentIsTheOneTheProxyKeeps()
    {
        var discovered = new TaskCompletionSource<ServerInfo>(TaskCreationOptions.RunContinuationsAsynchronously);
        var replaying = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var replayed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fixture = new EngineFixture(configure: environment => environment with { Discover = (_, _) => discovered.Task });
        var first = new Throttle(512 * 1024);
        var second = new Throttle(128 * 1024);
        fixture.Proxy.Writing = throttle =>
        {
            if (throttle != first) return Task.CompletedTask;
            replaying.SetResult();
            return replayed.Task;
        };

        var backup = fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.UpdateThrottleAsync(first);
        discovered.SetResult(new ServerInfo(new Uri("https://api.example/"), 16, "8"));
        await replaying.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var changing = fixture.Engine.UpdateThrottleAsync(second);
        replayed.SetResult();
        await changing;
        await backup;

        Assert.Equal([first, second], fixture.Proxy.Throttles);
    }

    [Fact]
    public async Task ABackupCancelledWhileTheStartingLimitIsStuckOnItsWayToTheProxyStops()
    {
        var discovered = new TaskCompletionSource<ServerInfo>(TaskCreationOptions.RunContinuationsAsynchronously);
        var replaying = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fixture = new EngineFixture(configure: environment => environment with { Discover = (_, _) => discovered.Task });
        fixture.Proxy.Writing = _ =>
        {
            replaying.SetResult();
            return new TaskCompletionSource().Task;
        };
        using var cancelling = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

        var backup = fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: cancelling.Token);
        await fixture.Engine.UpdateThrottleAsync(new Throttle(512 * 1024));
        discovered.SetResult(new ServerInfo(new Uri("https://api.example/"), 16, "8"));
        await replaying.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await cancelling.CancelAsync();
        var record = await backup.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Cancelled, record.Status);
        Assert.Equal(fixture.Proxy.Started, fixture.Proxy.Stopped);
    }

    [Fact]
    public async Task BrowsingSnapshotsDuringABackupLeavesTheUploadLimitWithTheBackup()
    {
        var fixture = new EngineFixture();
        fixture.Proxy.LaunchesSeparateHandles = true;
        var backingUp = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var limited = new Throttle(512 * 1024);
        fixture.Restic.Handler = async (invocation, _, _) =>
        {
            switch (invocation.Arguments[0])
            {
                case "backup":
                    backingUp.SetResult();
                    await release.Task;
                    return new ResticResult(0, string.Empty, string.Empty);
                case "snapshots":
                    return new ResticResult(0, "[]", string.Empty);
                default:
                    return new ResticResult(0, string.Empty, string.Empty);
            }
        };

        var backup = fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await backingUp.Task;
        await fixture.Engine.SnapshotsAsync(EngineFixture.Config, TestContext.Current.CancellationToken);
        await fixture.Engine.UpdateThrottleAsync(limited);
        release.SetResult();
        await backup;

        Assert.Equal([limited], fixture.Proxy.Launched[0].Throttles);
        Assert.Empty(fixture.Proxy.Launched[1].Throttles);
    }

    [Fact]
    public async Task AnUnreadableSnapshotTimeSaysSoWithoutAskingToRetry()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, _, _) => invocation.Arguments[0] == "snapshots"
            ? Result(0, """[{"id":"abc123","short_id":"abc","time":"0000-01-01T00:00:00Z","paths":[],"hostname":"pc"}]""")
            : Result(0);

        var error = await Assert.ThrowsAsync<PlainMessageException>(() => fixture.Engine.SnapshotsAsync(EngineFixture.Config, TestContext.Current.CancellationToken));

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorSnapshotTimeUnreadable, "abc"), ErrorMessage.Text(error, "futo.cloud"));
    }

    [Fact]
    public async Task AFailingCloudOnlyScanKeepsASuccessfulBackupComplete()
    {
        var fixture = new EngineFixture();
        var engine = new BackupEngine(fixture.Engine.Environment with { CloudOnlyScanner = new FailingScanner() });
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Summary);
            }

            return Result(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : "");
        };

        var record = await engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await engine.FlushOutboxAsync();

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Null(record.CloudOnlySkipped);
        Assert.Contains("end Complete", fixture.Api.Calls);
    }

    [Fact]
    public async Task BackupPassesCaseInsensitiveExcludesCloudFilesAndTheHost()
    {
        var fixture = new EngineFixture();
        await fixture.Engine.BackupAsync(EngineFixture.Config with { Excludes = ["*.iso"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments;
        Assert.Contains("--exclude-cloud-files", backup);
        Assert.Equal("*.iso", backup[backup.ToList().IndexOf("--iexclude") + 1]);
        Assert.Equal("test-pc", backup[backup.ToList().IndexOf("--host") + 1]);
        Assert.Equal("rest.connections=8", backup[backup.ToList().IndexOf("--option") + 1]);
        Assert.DoesNotContain("--use-fs-snapshot", backup);
    }

    [Fact]
    public async Task ABackupEvaluatesTheServersConnectionsFormulaWithThisComputersCores()
    {
        var fixture = new EngineFixture(configure: environment => environment with
        {
            Discover = (_, _) => Task.FromResult(new ServerInfo(new Uri("https://api.example/"), 16, "min(16, cores * 2) + 1")),
        });

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments;
        Assert.Equal("rest.connections=9", backup[backup.ToList().IndexOf("--option") + 1]);
    }

    [Fact]
    public async Task AConnectionsFormulaThatDoesNotParseFallsBackToThisComputersCores()
    {
        var fixture = new EngineFixture(configure: environment => environment with
        {
            Discover = (_, _) => Task.FromResult(new ServerInfo(new Uri("https://api.example/"), 16, "cores ** 2")),
        });

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments;
        Assert.Equal("rest.connections=4", backup[backup.ToList().IndexOf("--option") + 1]);
    }

    [Theory]
    [InlineData(null, null, "16", "rest.connections=16")]
    [InlineData("father", "ceph-1", "32", "rest.connections=5")]
    [InlineData("father", "ceph-2", "64", "rest.connections=12")]
    public async Task ABackupUsesThePackSizeAndConnectionsOfItsRepositorysSiteAndCluster(string? site, string? cluster, string packSize, string connections)
    {
        var fixture = PlacedFixture(site, cluster);

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments.ToList();
        Assert.Equal(packSize, backup[backup.IndexOf("--pack-size") + 1]);
        Assert.Equal(connections, backup[backup.IndexOf("--option") + 1]);
    }

    [Fact]
    public async Task RepositoryPlacementIsReusedAcrossResticSessions()
    {
        var fixture = PlacedFixture("father", "ceph-2");
        fixture.Restic.Handler = (invocation, _, _) => Result(0, invocation.Arguments[0] == "snapshots" ? "[]" : "");

        await fixture.Engine.BackupAsync(EngineFixture.Config with { Retention = SnapshotRetention.KeepAll }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.SnapshotsAsync(EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.Equal(1, fixture.Api.Listings);
        Assert.All(fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] != "version"), invocation => Assert.Contains("rest.connections=12", invocation.Arguments));
    }

    [Fact]
    public async Task ExpiredRepositoryPlacementIsRefreshedAndSurvivesATemporaryLookupFailure()
    {
        var discovery = new Rediscovery();
        var api = discovery.Fixture.Api;
        Assert.Equal((BackupStatus.Complete, "64", "rest.connections=12"), await discovery.BackUpAsync());

        api.Repositories[0] = api.Repositories[0] with { StorageClusterCode = "ceph-1" };
        discovery.Now += BackupEngine.ServerInfoLifetime;
        api.ListingFailure = new HttpRequestException("unreachable");
        Assert.Equal((BackupStatus.Complete, "64", "rest.connections=12"), await discovery.BackUpAsync());

        api.ListingFailure = null;
        Assert.Equal((BackupStatus.Complete, "32", "rest.connections=5"), await discovery.BackUpAsync());
    }

    [Fact]
    public async Task APlacementLearntFromOneServerIsNotUsedForAnother()
    {
        var other = PlacedServer with { ApiRoot = new Uri("https://other.example/") };
        var fixture = PlacedFixture("father", "ceph-2");
        var engine = new BackupEngine(fixture.Engine.Environment with { Discover = (url, _) => Task.FromResult(url.Host == "other.example" ? other : PlacedServer) });

        await engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        fixture.Api.Repositories[0] = fixture.Api.Repositories[0] with { StorageClusterCode = "ceph-1" };
        await engine.BackupAsync(EngineFixture.Config with { ServerUrl = new Uri("https://other.example/meta") }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var connections = fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] == "backup").Select(invocation => invocation.Arguments[invocation.Arguments.ToList().IndexOf("--option") + 1]);
        Assert.Equal(["rest.connections=12", "rest.connections=5"], connections);
    }

    [Fact]
    public async Task ARepositoryCreatedHereUsesItsSiteWithoutAnotherLookup()
    {
        var fixture = PlacedFixture(null, null);
        fixture.Api.CreatedSiteCode = "father";

        await fixture.Engine.EnsureRepositoryAsync(EngineFixture.Config with { RepositoryId = null }, TestContext.Current.CancellationToken);

        Assert.Contains("rest.connections=5", fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "init").Arguments);
        Assert.Equal(0, fixture.Api.Listings);
    }

    [Fact]
    public async Task APlacementThatCannotBeLookedUpLeavesTheBackupOnTheGlobalSettings()
    {
        var fixture = PlacedFixture("father", "ceph-2");
        fixture.Api.ListingFailure = new HttpRequestException("unreachable");
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Summary);
            }

            return Result(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : "");
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments.ToList();
        Assert.Equal("16", backup[backup.IndexOf("--pack-size") + 1]);
        Assert.Equal("rest.connections=16", backup[backup.IndexOf("--option") + 1]);
    }

    [Fact]
    public async Task ABackupAfterTheDiscoveryLifetimeUsesTheSettingsTheServerNowGives()
    {
        var discovery = new Rediscovery();

        var first = await discovery.BackUpAsync();
        discovery.Server = ReplacedServer;
        discovery.Now += BackupEngine.ServerInfoLifetime + TimeSpan.FromMinutes(1);
        var second = await discovery.BackUpAsync();

        Assert.Equal((BackupStatus.Complete, "64", "rest.connections=12"), first);
        Assert.Equal((BackupStatus.Complete, "32", "rest.connections=5"), second);
        Assert.Equal(2, discovery.Discoveries);
    }

    [Fact]
    public async Task ABackupWithinTheDiscoveryLifetimeKeepsTheSettingsAlreadyDiscovered()
    {
        var discovery = new Rediscovery();

        await discovery.BackUpAsync();
        discovery.Server = ReplacedServer;
        discovery.Now += BackupEngine.ServerInfoLifetime - TimeSpan.FromMinutes(1);
        var second = await discovery.BackUpAsync();

        Assert.Equal((BackupStatus.Complete, "64", "rest.connections=12"), second);
        Assert.Equal(1, discovery.Discoveries);
    }

    [Fact]
    public async Task ABackupKeepsTheLastDiscoveredSettingsWhileTheServerCannotBeRediscovered()
    {
        var discovery = new Rediscovery();

        await discovery.BackUpAsync();
        discovery.Failure = new HttpRequestException("unreachable");
        discovery.Now += BackupEngine.ServerInfoLifetime + TimeSpan.FromMinutes(1);
        var unreachable = await discovery.BackUpAsync();
        discovery.Now += BackupEngine.ServerInfoLifetime - TimeSpan.FromMinutes(1);
        var next = await discovery.BackUpAsync();

        Assert.Equal((BackupStatus.Complete, "64", "rest.connections=12"), unreachable);
        Assert.Equal((BackupStatus.Complete, "64", "rest.connections=12"), next);
        Assert.Equal(2, discovery.Discoveries);
    }

    [Fact]
    public async Task ABackupFailsWhenTheServerHasNeverBeenDiscovered()
    {
        var discovery = new Rediscovery { Failure = new HttpRequestException("unreachable") };

        var record = await discovery.Fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.DoesNotContain("backup", discovery.Fixture.Restic.Commands);
    }

    [Fact]
    public async Task ALinuxBackupPassesCaseSensitiveExcludesAndNoCloudFileFlag()
    {
        var fixture = new EngineFixture(platform: DesktopPlatform.Linux);
        await fixture.Engine.BackupAsync(EngineFixture.Config with { Folders = ["/home/test/Documents"], Excludes = ["*.iso"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments;
        Assert.DoesNotContain("--exclude-cloud-files", backup);
        Assert.DoesNotContain("--iexclude", backup);
        Assert.Equal("*.iso", backup[backup.ToList().IndexOf("--exclude") + 1]);
        Assert.Equal("/home/test/Documents", backup[^1]);
    }

    [Fact]
    public async Task TheAppsOwnFoldersAreLeftOutOfEveryBackupWhateverTheUserExcludes()
    {
        const string state = "/home/test/.local/state/futo-backups";
        var asked = new List<IReadOnlyList<string>>();
        var fixture = new EngineFixture(platform: DesktopPlatform.Linux, configure: environment => environment with
        {
            AlwaysExcluded = folders =>
            {
                asked.Add(folders);
                return [state, "/srv/test/state/futo-backups"];
            },
        });
        string[] chosen = ["/home/test", "/srv/test"];
        await fixture.Engine.BackupAsync(EngineFixture.Config with { Folders = chosen, Excludes = ["*.iso", "!/home/test/.local", state, $"!{state}/secrets.json"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments;
        var excludes = backup.Select((argument, index) => argument == "--exclude" ? backup[index + 1] : null).OfType<string>().ToList();

        Assert.Equal(chosen, Assert.Single(asked));
        Assert.Equal(["*.iso", "!/home/test/.local", $"!{state}/secrets.json", state, "/srv/test/state/futo-backups"], excludes);
        Assert.True(Exclusions.IsExcluded(state + "/secrets.json", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded("/srv/test/state/futo-backups/secrets.json", excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task ABackupWithUnreadableFilesWarnsListsThemAndDoesNotPrune()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, _, _) => invocation.Arguments[0] == "backup"
            ? Result(3, stderr: """{"message_type":"error","error":{"message":"open C:\\Users\\test\\Documents\\a.pst: The process cannot access the file because it is being used by another process."},"during":"archival","item":"C:\\Users\\test\\Documents\\a.pst"}""")
            : Result(0, """{"total_size":1}""");
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal(@"C:\Users\test\Documents\a.pst", warning.Path);
        Assert.StartsWith("The process cannot access the file", warning.Reason);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AFailedBackupNamesTheCauseAndDoesNotPrune()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, _, _) => invocation.Arguments[0] == "backup"
            ? Result(1, stderr: """{"message_type":"exit_error","code":1,"message":"Fatal: unable to open config file: unexpected HTTP response (503)"}""")
            : Result(0);
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Contains("did not respond", record.Message);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AServerResponseThatCannotBeReadFailsTheBackupAsAServerProblem()
    {
        var fixture = new EngineFixture(configure: environment => environment with { Discover = (_, _) => throw new HttpRequestException(HttpRequestError.InvalidResponse, "Received an invalid status code: '2x0'.") });

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Equal(Text.ErrorCouldNotReadResponse, record.Message);
        Assert.Equal(new BackupRunOutcome.Failed(BackupFailureReason.Server), BackupRunOutcome.From(record));
    }

    [Fact]
    public async Task AServerWithNoDiscoveryDocumentFailsTheBackupAsAServerProblem()
    {
        var fixture = new EngineFixture(configure: environment => environment with { Discover = new Discovery(new FakeHttp().Respond(404).Client()).ResolveAsync });

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Equal(Text.ErrorNotAFutoBackupsServer, record.Message);
        Assert.Equal(BackupFailureReason.Server, BackupFailureReasons.FromMessage(record.Message));
    }

    [Fact]
    public async Task ResticStoppedByTheSystemsSignalIsRecordedAsInterruptedAndDoesNotPrune()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, _, _) => invocation.Arguments[0] == "backup"
            ? Result(ResticExitCode.Interrupted, stderr: "signal terminated received, cleaning up\n")
            : Result(0);

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Incomplete, record.Status);
        Assert.Null(record.Message);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Theory]
    [InlineData("0.20.0+futo.5", true, true)]
    [InlineData("0.20.0+futo.5.dev.abc1234", true, true)]
    [InlineData("0.20.0+futo.12.abc1234", true, true)]
    [InlineData("0.19.1+futo.3+futo.520db2d", false, true)]
    [InlineData("0.18.1+futo.abc1234", false, true)]
    [InlineData("0.18.1", false, false)]
    public async Task OnlyAResticThatCanStopGracefullyIsAskedToStopWhenItsStdinCloses(string version, bool graceful, bool futo)
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = BackingUpWith(version);

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        Assert.Equal(graceful, backup.Arguments.Contains("--graceful-stop"));
        Assert.Equal(graceful, backup.Arguments.Contains("--stop-on-stdin-close"));
        Assert.Equal(graceful, backup.StopsOnStdinClose);
        Assert.Equal(futo, backup.Arguments.Contains("--walk-concurrency"));
        Assert.All(fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] != "backup"), invocation => Assert.False(invocation.StopsOnStdinClose));
    }

    [Fact]
    public async Task ANoticeThatTheStopIsOverOnlyKillsTheBackupItself()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = BackingUpWith("0.20.0+futo.5");
        using var kill = new CancellationTokenSource();

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, null, TestContext.Current.CancellationToken, kill.Token);

        Assert.Equal(kill.Token, fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Kill);
        Assert.All(fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] != "backup"), invocation => Assert.Equal(CancellationToken.None, invocation.Kill));
    }

    [Theory]
    [InlineData(ResticExitCode.Interrupted)]
    [InlineData(1)]
    public async Task ABackupThatEndsAfterTheUserStoppedItIsRecordedAsCancelled(int exitCode)
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Restic.Handler = async (invocation, _, _) =>
        {
            if (invocation.Arguments[0] != "backup") return new ResticResult(0, string.Empty, string.Empty);
            await cancellation.CancelAsync();
            return new ResticResult(exitCode, string.Empty, "backup stopped before completion\n");
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, cancellation.Token);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal((BackupStatus.Cancelled, null), (record.Status, record.Message));
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
        Assert.Equal(["start", "end Cancelled"], fixture.Api.Calls);
    }

    [Fact]
    public async Task ABackupThatStopsGracefullyDuringAnInterruptedShutDownIsPublishedAsIncomplete()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Restic.Handler = async (invocation, _, _) =>
        {
            if (invocation.Arguments[0] != "backup") return new ResticResult(0, string.Empty, string.Empty);
            await cancellation.CancelAsync();
            return new ResticResult(ResticExitCode.Interrupted, string.Empty, "backup stopped before completion\n");
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, () => true, cancellation.Token);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal((BackupStatus.Incomplete, null), (record.Status, record.Message));
        Assert.Equal(["start", "end Incomplete"], fixture.Api.Calls);
    }

    [Fact]
    public async Task ABackupThatFinishesWhileItIsBeingStoppedKeepsItsSnapshotButSkipsThePrune()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Restic.Handler = async (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                await cancellation.CancelAsync();
                onLine!(Summary);
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, cancellation.Token);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Contains(Text.ErrorDeletingOldSnapshotsStopped, record.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task CancellingABackupRecordsItAsCancelledNotFailed()
    {
        var fixture = new EngineFixture();
        using var cancellation = new CancellationTokenSource();
        fixture.Restic.Handler = async (invocation, _, token) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                await cancellation.CancelAsync();
                token.ThrowIfCancellationRequested();
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, cancellation.Token);
        await fixture.Engine.FlushOutboxAsync();
        Assert.Equal(BackupStatus.Cancelled, record.Status);
        Assert.Equal(["start", "end Cancelled"], fixture.Api.Calls);
    }

    [Fact]
    public async Task ABackupCancelledByAnInterruptedShutDownIsPublishedAsIncomplete()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var interrupted = false;
        fixture.Restic.Handler = async (invocation, _, token) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                interrupted = true;
                await cancellation.CancelAsync();
                token.ThrowIfCancellationRequested();
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, () => interrupted, cancellation.Token);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(["start", "end Incomplete"], fixture.Api.Calls);
        Assert.Equal("incomplete", fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data["lastBackupStatus"]);
        Assert.Equal((BackupStatus.Incomplete, null), (record.Status, record.Message));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AHelperFailingDuringAnInterruptedShutDownIsPublishedAsIncomplete(bool proxyThrows)
    {
        var fixture = new EngineFixture();
        var interrupted = false;
        fixture.Restic.Handler = (invocation, _, _) =>
        {
            if (invocation.Arguments[0] != "backup") return Result(0);
            interrupted = true;
            return proxyThrows
                ? Task.FromException<ResticResult>(new IOException("restic-proxy closed the connection"))
                : Result(1, stderr: """{"message_type":"exit_error","code":1,"message":"Fatal: unable to save snapshot: context canceled"}""");
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, () => interrupted, TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(["start", "end Incomplete"], fixture.Api.Calls);
        var finished = fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data;
        Assert.Equal("incomplete", finished["lastBackupStatus"]);
        Assert.False(finished.ContainsKey("error"));
        Assert.Equal((BackupStatus.Incomplete, null), (record.Status, record.Message));
    }

    [Theory]
    [InlineData(ResticExitCode.Success, BackupStatus.Complete)]
    [InlineData(ResticExitCode.CouldNotReadSource, BackupStatus.Warn)]
    public async Task ABackupThatFinishesDuringAnInterruptedShutDownKeepsItsResult(int exitCode, BackupStatus expected)
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            switch (invocation.Arguments[0])
            {
                case "backup":
                    onLine!(Summary);
                    return Result(exitCode, stderr: """{"message_type":"error","error":{"message":"open C:\\Users\\test\\Documents\\a.pst: Access is denied."},"during":"archival","item":"C:\\Users\\test\\Documents\\a.pst"}""");
                case "stats":
                    return Result(0, """{"total_size":4242}""");
                default:
                    return Result(0);
            }
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, () => true, TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(expected, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal(["start", "size 4242", $"end {expected}"], fixture.Api.Calls);
    }

    [Fact]
    public async Task AnInterruptedShutDownDuringThePruneKeepsTheBackupComplete()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var interrupted = false;
        fixture.Restic.Handler = async (invocation, onLine, token) =>
        {
            switch (invocation.Arguments[0])
            {
                case "backup":
                    onLine!(Summary);
                    break;
                case "forget":
                    interrupted = true;
                    await cancellation.CancelAsync();
                    token.ThrowIfCancellationRequested();
                    break;
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, null, () => interrupted, cancellation.Token);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal((BackupStatus.Complete, "abc123"), (record.Status, record.SnapshotId));
        Assert.Equal(["start", "end Complete"], fixture.Api.Calls);
    }

    [Fact]
    public async Task CancellingWhileReadingRepositoryStatsKeepsTheSavedBackupComplete()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Restic.Handler = async (invocation, onLine, token) =>
        {
            switch (invocation.Arguments[0])
            {
                case "backup":
                    onLine!(Summary);
                    break;
                case "stats":
                    await cancellation.CancelAsync();
                    token.ThrowIfCancellationRequested();
                    break;
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: cancellation.Token);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
    }

    [Fact]
    public async Task KeepAllNeverRunsForget()
    {
        var fixture = new EngineFixture();
        await fixture.Engine.BackupAsync(EngineFixture.Config with { Retention = SnapshotRetention.KeepAll }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AWriteOnceBackupNeverRunsForgetWhateverTheRetention()
    {
        var fixture = new EngineFixture();
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config with { WriteOnce = true }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
    }

    [Fact]
    public async Task ABackupTheServerCallsWriteOnceNeverRunsForgetBeforeTheAppKnows()
    {
        var fixture = new EngineFixture();
        string[] commandsWhenChecking = [];
        fixture.Api.Listing = _ =>
        {
            commandsWhenChecking = [.. fixture.Restic.Commands];
            return Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository("repo-1", "test-pc", true)]);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Contains("backup", commandsWhenChecking);
        Assert.DoesNotContain("forget", commandsWhenChecking);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
        Assert.Contains("stats", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
    }

    [Fact]
    public async Task AnotherRepositoryBeingWriteOnceDoesNotStopForget()
    {
        var fixture = new EngineFixture();
        fixture.Api.Repositories.AddRange([new RemoteRepository("repo-1", "test-pc", false), new RemoteRepository("repo-2", "laptop", true)]);

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Contains("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task ForgetCanRunWhenTheServerHasTurnedWriteOnceOff()
    {
        var fixture = new EngineFixture();
        fixture.Api.Repositories.Add(new RemoteRepository("repo-1", "test-pc", false));

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config with { WriteOnce = true }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Contains("forget", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WhenTheServerCannotSayWhetherTheBackupIsWriteOnceTheAppsOwnSettingDecides(bool writeOnce)
    {
        var fixture = new EngineFixture();
        var checkedServer = false;
        fixture.Api.Listing = _ =>
        {
            checkedServer = true;
            return Task.FromException<IReadOnlyList<RemoteRepository>>(new HttpRequestException("offline"));
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config with { WriteOnce = writeOnce }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.True(checkedServer);
        Assert.Equal(!writeOnce, fixture.Restic.Commands.Contains("forget"));
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
    }

    [Fact]
    public async Task AServerThatNeverAnswersWhetherTheBackupIsWriteOnceLeavesTheDecisionToTheAppsOwnSetting()
    {
        var fixture = new EngineFixture(configure: environment => environment with { WriteOnceCheckTimeout = TimeSpan.FromMilliseconds(50) });
        fixture.Api.Listing = async token =>
        {
            await Task.Delay(Timeout.Infinite, token);
            return [];
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Contains("forget", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
    }

    [Fact]
    public async Task CancellingWhileAskingWhetherTheBackupIsWriteOnceKeepsTheSavedBackupComplete()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Api.Listing = async token =>
        {
            await cancellation.CancelAsync();
            token.ThrowIfCancellationRequested();
            return [];
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: cancellation.Token);

        Assert.DoesNotContain("forget", fixture.Restic.Commands);
        Assert.DoesNotContain("stats", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(Text.ErrorDeletingOldSnapshotsStopped, record.Message);
    }

    [Fact]
    public async Task AnInvalidRetentionPolicyKeepsEverySnapshotAndSaysSo()
    {
        var fixture = new EngineFixture();
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config with { Retention = new SnapshotRetention(new RetentionPolicy()) }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Contains("kept the old snapshots", record.Message);
    }

    [Fact]
    public async Task ACleanUpFailureKeepsTheBackupCompleteAndReportsItSeparately()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, _, _) => invocation.Arguments[0] == "forget" ? Result(1, stderr: "Fatal: repository is locked") : Result(0, """{"total_size":1}""");
        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.StartsWith("Could not delete old snapshots", record.Message);
        Assert.Equal(BackupStatus.Failed, record.CleanUp?.Status);
        Assert.Equal(record.Message, record.CleanUp?.Message);
    }

    [Fact]
    public async Task TheCleanUpAfterABackupIsTimedAndReturnedWithIt()
    {
        var now = DateTimeOffset.Parse("2026-11-25T12:00:00Z", CultureInfo.InvariantCulture);
        var fixture = new EngineFixture(configure: environment => environment with { Now = () => now });
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            switch (invocation.Arguments[0])
            {
                case "backup":
                    now = now.AddMinutes(5);
                    onLine!(Summary);
                    return Result(0);
                case "forget":
                    now = now.AddSeconds(42);
                    return Result(0);
                case "stats":
                    now = now.AddSeconds(3);
                    return Result(0, """{"total_size":4242}""");
                default:
                    return Result(0);
            }
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var start = DateTimeOffset.Parse("2026-11-25T12:05:00Z", CultureInfo.InvariantCulture);
        Assert.Equal(new CleanUpOutcome(BackupStatus.Complete, start, start.AddSeconds(42)), record.CleanUp);
        Assert.Null(record.Message);
        Assert.Equal(start.AddSeconds(45), record.FinishedAt);
    }

    [Fact]
    public async Task ACleanUpStoppedByCancellingIsListedAsCancelled()
    {
        var fixture = new EngineFixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Summary);
            }

            if (invocation.Arguments[0] != "forget") return Result(0);
            cancellation.Cancel();
            throw new OperationCanceledException(cancellation.Token);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: cancellation.Token);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(BackupStatus.Cancelled, record.CleanUp?.Status);
        Assert.Equal("Deleting old snapshots stopped early", record.CleanUp?.Message);
    }

    [Fact]
    public async Task NoCleanUpIsListedWhenForgetDoesNotRun()
    {
        var fixture = new EngineFixture();
        var keepAll = await fixture.Engine.BackupAsync(EngineFixture.Config with { Retention = SnapshotRetention.KeepAll }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        var writeOnce = await fixture.Engine.BackupAsync(EngineFixture.Config with { WriteOnce = true }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        var invalid = await fixture.Engine.BackupAsync(EngineFixture.Config with { Retention = new SnapshotRetention(new RetentionPolicy()) }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        fixture.Restic.Handler = (invocation, _, _) => Result(invocation.Arguments[0] == "backup" ? 1 : 0, stderr: "Fatal: unable to open repository");
        var failed = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.All([keepAll, writeOnce, invalid, failed], record => Assert.Null(record.CleanUp));
        Assert.Equal(BackupStatus.Failed, failed.Status);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task OnlyOneOperationRunsAtATime()
    {
        var fixture = new EngineFixture();
        var release = new TaskCompletionSource();
        fixture.Restic.Handler = async (invocation, _, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                await release.Task;
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };
        var first = fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        while (!fixture.Engine.IsRunning) await Task.Yield();
        var busy = await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken));
        Assert.Equal(EngineError.Busy, busy.Error);
        release.SetResult();
        await first;
        Assert.False(fixture.Engine.IsRunning);
    }

    [Fact]
    public async Task ABackupWithoutTheKeyOrSignInRefusesToStart()
    {
        var fixture = new EngineFixture();
        fixture.Secrets.Delete(SecretKey.MasterKey);
        var missing = await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken));
        Assert.Equal(EngineError.MissingMasterKey, missing.Error);
        fixture.Secrets.Delete(SecretKey.AccessToken);
        var notLoggedIn = await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken));
        Assert.Equal(EngineError.NotLoggedIn, notLoggedIn.Error);
        Assert.Empty(fixture.Restic.Invocations);
    }

    [Fact]
    public async Task TelemetryIsOnlySentAfterConsent()
    {
        var fixture = new EngineFixture();
        await fixture.Engine.BackupAsync(EngineFixture.Config with { TelemetryConsentedAt = null }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();
        Assert.Empty(fixture.Api.Logs);

        await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();
        var summaries = fixture.Api.Logs.Select(log => log.Summary).ToList();
        Assert.Contains("Running backup", summaries);
        Assert.Contains("Backup finished", summaries);
    }

    [Fact]
    public async Task VerifyingAKeyDistinguishesAWrongKeyFromAnError()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (_, _, _) => Result(ResticExitCode.WrongPassword);
        Assert.False(await fixture.Engine.VerifyMasterKeyAsync(EngineFixture.MasterKey, EngineFixture.Config, "repo-1", TestContext.Current.CancellationToken));
        fixture.Restic.Handler = (_, _, _) => Result(1, stderr: "Fatal: boom");
        await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.VerifyMasterKeyAsync(EngineFixture.MasterKey, EngineFixture.Config, "repo-1", TestContext.Current.CancellationToken));
        await Assert.ThrowsAsync<InvalidMasterKeyException>(() => fixture.Engine.VerifyMasterKeyAsync("nope", EngineFixture.Config, "repo-1", TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ImportingAKeyNormalisesIt()
    {
        var fixture = new EngineFixture();
        fixture.Engine.ImportMasterKey("0011-2233 4455 6677 8899 AABB CCDD EEFF 0011 2233 4455 6677 8899 AABB CCDD EEFF");
        Assert.Equal(EngineFixture.MasterKey, fixture.Engine.StoredMasterKey());
        Assert.Throws<InvalidMasterKeyException>(() => fixture.Engine.ImportMasterKey("abc"));
        await Task.CompletedTask;
    }

    [Theory]
    [InlineData("windows", new[] { "b", "a" })]
    [InlineData("linux", new[] { "d" })]
    public async Task OnlyBackupsOfThisPlatformAreOfferedForReconnectingThisPcsFirst(string platform, string[] expected)
    {
        var fixture = new EngineFixture(platform: platform == "windows" ? DesktopPlatform.Windows : DesktopPlatform.Linux);
        fixture.Api.Repositories.AddRange([
            new("a", "OTHER-PC", false, ConnectionType: "windows"),
            new("b", "test-pc", false, ConnectionType: "windows"),
            new("c", "MacBook", false, ConnectionType: "macos"),
            new("d", "laptop", false, ConnectionType: "linux"),
        ]);
        var offered = await fixture.Engine.RepositoriesOfThisTypeAsync(EngineFixture.Config, TestContext.Current.CancellationToken);
        Assert.Equal(expected, offered.Select(repository => repository.Id));
    }

    [Fact]
    public async Task EnsuringARepositoryCreatesAndInitialisesItOnce()
    {
        var fixture = new EngineFixture();
        var id = await fixture.Engine.EnsureRepositoryAsync(EngineFixture.Config with { RepositoryId = null }, TestContext.Current.CancellationToken);
        Assert.Equal("repo-1", id);
        Assert.Equal(["create test-pc"], fixture.Api.Calls);
        Assert.Contains("init", fixture.Restic.Commands);
        Assert.Equal("repo-1", await fixture.Engine.EnsureRepositoryAsync(EngineFixture.Config, TestContext.Current.CancellationToken));
        Assert.Single(fixture.Api.Calls);
    }

    [Fact]
    public async Task RestoringAWholeSnapshotClaimsAFreeFolderForEachRoot()
    {
        var fixture = new EngineFixture(platform: DesktopPlatform.Current);
        var target = Directory.CreateTempSubdirectory("futo-restore-").FullName;
        Directory.CreateDirectory(Path.Combine(target, "Documents"));
        var (documents, tree) = OperatingSystem.IsWindows() ? (@"C:\Users\test\Documents", "/C/Users/test/Documents") : ("/home/test/Documents", "/home/test/Documents");
        var items = RestorePlan.Items([documents], target, PathStyle.Current);
        var restored = await fixture.Engine.RestoreAsync(EngineFixture.Config, "snap", items, _ => { }, cancellation: TestContext.Current.CancellationToken);
        Assert.Equal([Path.Combine(target, "Documents 2")], restored);
        var restore = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "restore").Arguments;
        Assert.Equal($"snap:{tree}", restore[^1]);
        Assert.Equal("never", restore[restore.ToList().IndexOf("--overwrite") + 1]);
        Directory.Delete(target, true);
    }

    [Theory]
    [InlineData("Documents", 1)]
    [InlineData("Pictures", 2)]
    public async Task CancellingAFolderRestoreReportsEveryFolderItWroteInto(string cancelledFolder, int expectedCount)
    {
        var fixture = new EngineFixture(platform: DesktopPlatform.Current);
        var target = Directory.CreateTempSubdirectory("futo-restore-").FullName;
        var home = OperatingSystem.IsWindows() ? @"C:\Users\test" : "/home/test";
        var items = RestorePlan.Items([Path.Combine(home, "Documents"), Path.Combine(home, "Pictures")], target, PathStyle.Current);
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        fixture.Restic.Handler = async (invocation, _, token) =>
        {
            var arguments = invocation.Arguments;
            if (arguments[0] == "restore" && arguments[^1].EndsWith(cancelledFolder, StringComparison.Ordinal))
            {
                var destination = arguments[arguments.ToList().IndexOf("--target") + 1];
                await File.WriteAllTextAsync(Path.Combine(destination, "partial.txt"), "partial", token);
                await cancellation.CancelAsync();
                token.ThrowIfCancellationRequested();
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        var incomplete = await Assert.ThrowsAsync<RestoreIncompleteException>(() => fixture.Engine.RestoreAsync(EngineFixture.Config, "snap", items, _ => { }, cancellation: cancellation.Token));

        Assert.True(ErrorMessage.IsCancellation(incomplete.Cause));
        Assert.Equal(new[] { Path.Combine(target, "Documents"), Path.Combine(target, "Pictures") }.Take(expectedCount), incomplete.Restored);
        Directory.Delete(target, true);
    }

    [Fact]
    public async Task AKeyFileLeftByACrashedKeyChangeIsRemovedBeforeTheNextBackup()
    {
        var temporary = Directory.CreateTempSubdirectory().FullName;
        var fixture = new EngineFixture(temporary);
        var leftover = Path.Combine(temporary, "futo-backups-key-" + Guid.NewGuid());
        Directory.CreateDirectory(leftover);
        await File.WriteAllTextAsync(Path.Combine(leftover, "password"), "secret", TestContext.Current.CancellationToken);

        var finished = await fixture.Engine.FinishPendingKeyRotationAsync(EngineFixture.Config, TestContext.Current.CancellationToken);

        Assert.False(finished);
        Assert.False(Directory.Exists(leftover));
    }

    private const string Unreachable = """{"message_type":"exit_error","code":1,"message":"Fatal: unable to open config file: Get \"http://127.0.0.1:50000/repo-1/config\": dial tcp: lookup api.example: no such host"}""";

    [Fact]
    public async Task ABackupThatCannotOpenTheRepositoryFailsBeforeReadingAnyData()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] != "backup") return Result(0);
            onLine!("""{"message_type":"status","percent_done":0,"total_files":0,"files_done":0,"total_bytes":0,"bytes_done":0}""");
            return Result(1, stderr: Unreachable);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.True(record.FailedBeforeReading);
    }

    [Fact]
    public async Task ABackupThatLosesTheNetworkAfterReadingFilesDoesNotFailBeforeReading()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] != "backup") return Result(0);
            onLine!("""{"message_type":"status","percent_done":0.1,"total_files":20,"files_done":2,"total_bytes":100,"bytes_done":10}""");
            return Result(1, stderr: Unreachable);
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.False(record.FailedBeforeReading);
    }

    [Fact]
    public async Task AServerThatCannotBeFoundFailsTheBackupBeforeResticStarts()
    {
        var fixture = new EngineFixture(configure: environment => environment with { Discover = (_, _) => Task.FromException<ServerInfo>(new HttpRequestException(HttpRequestError.NameResolutionError)) });

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.True(record.FailedBeforeReading);
        Assert.Empty(fixture.Restic.Invocations);
    }

    [Fact]
    public async Task OnlyAFailedBackupFailsBeforeReading()
    {
        var fixture = new EngineFixture();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Summary);
            }

            return Result(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : "");
        };

        var record = await fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.False(record.FailedBeforeReading);
    }

    private sealed class Rediscovery
    {
        public Rediscovery()
        {
            Fixture = new EngineFixture(configure: environment => environment with { Now = () => Now, Discover = Discover });
            Fixture.Api.Repositories.Add(new RemoteRepository("repo-1", "test-pc", false, SiteCode: "father", StorageClusterCode: "ceph-2"));
            Fixture.Restic.Handler = (invocation, onLine, _) =>
            {
                if (invocation.Arguments[0] == "backup")
                {
                    onLine!(Summary);
                }

                return Result(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : "");
            };
        }

        public EngineFixture Fixture { get; }

        public DateTimeOffset Now { get; set; } = new(2026, 11, 25, 12, 0, 0, TimeSpan.Zero);

        public ServerInfo Server { get; set; } = PlacedServer;

        public Exception? Failure { get; set; }

        public int Discoveries { get; private set; }

        public async Task<(BackupStatus Status, string PackSize, string Connections)> BackUpAsync()
        {
            var record = await Fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
            var backup = Fixture.Restic.Invocations.Last(invocation => invocation.Arguments[0] == "backup").Arguments.ToList();
            return (record.Status, backup[backup.IndexOf("--pack-size") + 1], backup[backup.IndexOf("--option") + 1]);
        }

        private Task<ServerInfo> Discover(Uri url, CancellationToken cancellation)
        {
            Discoveries++;
            return Failure is { } failure ? Task.FromException<ServerInfo>(failure) : Task.FromResult(Server);
        }
    }

    private sealed class FailingScanner : ICloudOnlyScanner
    {
        public CloudOnlySkip? Scan(IReadOnlyList<string> folders, IReadOnlyList<string> excludes, CancellationToken cancellation) =>
            throw new IOException("The device is not ready.");
    }

    private static readonly TimeZoneInfo Paris = TimeZoneInfo.FindSystemTimeZoneById("Europe/Paris");

    [Fact]
    public async Task ReportsTheScheduleOnceUntilItChanges()
    {
        var fixture = new EngineFixture();
        var config = EngineFixture.Config;

        await fixture.Engine.ReportScheduleAsync(config, Paris, TestContext.Current.CancellationToken);
        await fixture.Engine.ReportScheduleAsync(config, Paris, TestContext.Current.CancellationToken);
        await fixture.Engine.ReportScheduleAsync(config with { SchedulePaused = true }, Paris, TestContext.Current.CancellationToken);

        Assert.Equal([false, true], fixture.Api.Schedules.Select(schedule => schedule.Report.Paused));
        Assert.All(fixture.Api.Schedules, schedule => Assert.Equal("repo-1", schedule.RepositoryId));
    }

    [Fact]
    public async Task OverlappingReportsLeaveTheLatestScheduleOnTheServer()
    {
        var fixture = new EngineFixture();
        var config = EngineFixture.Config;
        var hold = new TaskCompletionSource();
        fixture.Api.HoldSchedule = _ => hold.Task;

        var first = fixture.Engine.ReportScheduleAsync(config, Paris, TestContext.Current.CancellationToken);
        var second = fixture.Engine.ReportScheduleAsync(config with { SchedulePaused = true }, Paris, TestContext.Current.CancellationToken);
        hold.SetResult();
        await Task.WhenAll(first, second);
        await fixture.Engine.ReportScheduleAsync(config with { SchedulePaused = true }, Paris, TestContext.Current.CancellationToken);

        Assert.Equal([false, true], fixture.Api.Schedules.Select(schedule => schedule.Report.Paused));
    }

    [Fact]
    public async Task QueuedReportsKeepTheSessionTheyWereMadeIn()
    {
        var fixture = new EngineFixture();
        var config = EngineFixture.Config;
        var hold = new TaskCompletionSource();
        fixture.Api.HoldSchedule = _ => hold.Task;

        var first = fixture.Engine.ReportScheduleAsync(config, Paris, TestContext.Current.CancellationToken);
        var second = fixture.Engine.ReportScheduleAsync(config with { SchedulePaused = true }, Paris, TestContext.Current.CancellationToken);
        fixture.Secrets.Set(SecretKey.AccessToken, "other-session");
        hold.SetResult();
        await Task.WhenAll(first, second);

        Assert.Equal(["token", "token"], fixture.ApiTokens);
    }

    [Fact]
    public async Task ReportsTheScheduleAgainAfterAFailure()
    {
        var fixture = new EngineFixture();
        fixture.Api.FailSchedules = true;

        await Assert.ThrowsAsync<HttpRequestException>(() => fixture.Engine.ReportScheduleAsync(EngineFixture.Config, Paris, TestContext.Current.CancellationToken));
        fixture.Api.FailSchedules = false;
        await fixture.Engine.ReportScheduleAsync(EngineFixture.Config, Paris, TestContext.Current.CancellationToken);

        Assert.Single(fixture.Api.Schedules);
    }

    [Fact]
    public async Task AReportBurstKeepsTheLatestScheduleForEachRepository()
    {
        var fixture = new EngineFixture();
        var firstRepository = EngineFixture.Config;
        var secondRepository = firstRepository with { RepositoryId = "repo-2" };
        var cancellation = TestContext.Current.CancellationToken;
        var hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Api.HoldSchedule = _ => hold.Task;

        var first = fixture.Engine.ReportScheduleAsync(firstRepository, Paris, cancellation);
        var superseded = fixture.Engine.ReportScheduleAsync(firstRepository with { Schedule = Schedule.Manual }, Paris, cancellation);
        var latestFirst = fixture.Engine.ReportScheduleAsync(firstRepository with { SchedulePaused = true }, Paris, cancellation);
        var latestSecond = fixture.Engine.ReportScheduleAsync(secondRepository, Paris, cancellation);
        hold.SetResult();
        await Task.WhenAll(first, superseded, latestFirst, latestSecond);

        Assert.Equal(
            [("repo-1", false), ("repo-1", true), ("repo-2", false)],
            fixture.Api.Schedules.Select(schedule => (schedule.RepositoryId, schedule.Report.Paused)));
    }

    [Fact]
    public async Task RepeatingAScheduleDoesNotSuppressAChangeForAnotherRepository()
    {
        var fixture = new EngineFixture();
        var firstRepository = EngineFixture.Config;
        var secondRepository = firstRepository with { RepositoryId = "repo-2" };
        var cancellation = TestContext.Current.CancellationToken;
        await fixture.Engine.ReportScheduleAsync(firstRepository, Paris, cancellation);
        var hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Api.HoldSchedule = _ => hold.Task;

        var firstSecond = fixture.Engine.ReportScheduleAsync(secondRepository, Paris, cancellation);
        var latestSecond = fixture.Engine.ReportScheduleAsync(secondRepository with { SchedulePaused = true }, Paris, cancellation);
        var repeatedFirst = fixture.Engine.ReportScheduleAsync(firstRepository, Paris, cancellation);
        hold.SetResult();
        await Task.WhenAll(firstSecond, latestSecond, repeatedFirst);

        Assert.Equal(
            [("repo-1", false), ("repo-2", false), ("repo-2", true)],
            fixture.Api.Schedules.Select(schedule => (schedule.RepositoryId, schedule.Report.Paused)));
    }

    [Fact]
    public async Task AFailedScheduleIsRetriedAndAnotherRepositoryStillReports()
    {
        var fixture = new EngineFixture();
        var firstRepository = EngineFixture.Config;
        var paused = firstRepository with { SchedulePaused = true };
        var secondRepository = firstRepository with { RepositoryId = "repo-2" };
        var cancellation = TestContext.Current.CancellationToken;
        var hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Api.HoldSchedule = _ => hold.Task;
        fixture.Api.RejectsSchedule = (id, report) => id == firstRepository.RepositoryId && report.Paused;

        var first = fixture.Engine.ReportScheduleAsync(firstRepository, Paris, cancellation);
        var rejected = fixture.Engine.ReportScheduleAsync(paused, Paris, cancellation);
        var other = fixture.Engine.ReportScheduleAsync(secondRepository, Paris, cancellation);
        hold.SetResult();
        await first;
        await Assert.ThrowsAsync<HttpRequestException>(() => rejected);
        await other;

        Assert.Equal(
            [("repo-1", false), ("repo-2", false)],
            fixture.Api.Schedules.Select(schedule => (schedule.RepositoryId, schedule.Report.Paused)));

        fixture.Api.RejectsSchedule = null;
        await fixture.Engine.ReportScheduleAsync(paused, Paris, cancellation);

        Assert.Equal(
            [("repo-1", false), ("repo-2", false), ("repo-1", true)],
            fixture.Api.Schedules.Select(schedule => (schedule.RepositoryId, schedule.Report.Paused)));
    }

    [Fact]
    public async Task AQueuedScheduleFailureReachesTheRepositoryThatSubmittedIt()
    {
        var fixture = new EngineFixture();
        var cancellation = TestContext.Current.CancellationToken;
        var hold = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Api.HoldSchedule = _ => hold.Task;
        fixture.Api.RejectsSchedule = (id, _) => id == "repo-2";

        var first = fixture.Engine.ReportScheduleAsync(EngineFixture.Config, Paris, cancellation);
        var update = fixture.Engine.ReportScheduleAsync(EngineFixture.Config with { SchedulePaused = true }, Paris, cancellation);
        var rejected = fixture.Engine.ReportScheduleAsync(EngineFixture.Config with { RepositoryId = "repo-2" }, Paris, cancellation);
        hold.SetResult();

        await Task.WhenAll(first, update);
        await Assert.ThrowsAsync<HttpRequestException>(() => rejected);
    }

    [Fact]
    public async Task AFailedScheduleIsRetriedOnlyByItsOwnRepository()
    {
        var fixture = new EngineFixture();
        var firstRepository = EngineFixture.Config;
        var secondRepository = firstRepository with { RepositoryId = "repo-2" };
        var cancellation = TestContext.Current.CancellationToken;
        List<string> attempts = [];
        fixture.Api.HoldSchedule = id =>
        {
            attempts.Add(id);
            return Task.CompletedTask;
        };
        fixture.Api.RejectsSchedule = (id, _) => id == firstRepository.RepositoryId;

        await Assert.ThrowsAsync<HttpRequestException>(() => fixture.Engine.ReportScheduleAsync(firstRepository, Paris, cancellation));
        await fixture.Engine.ReportScheduleAsync(secondRepository, Paris, cancellation);
        await fixture.Engine.ReportScheduleAsync(secondRepository with { SchedulePaused = true }, Paris, cancellation);

        Assert.Equal(["repo-1", "repo-2", "repo-2"], attempts);
    }

    [Fact]
    public async Task AScheduleRevertedDuringAnotherRepositorysReportIsNotSent()
    {
        var fixture = new EngineFixture();
        var firstRepository = EngineFixture.Config;
        var secondRepository = firstRepository with { RepositoryId = "repo-2" };
        var thirdRepository = firstRepository with { RepositoryId = "repo-3" };
        var cancellation = TestContext.Current.CancellationToken;
        await fixture.Engine.ReportScheduleAsync(firstRepository, Paris, cancellation);
        await fixture.Engine.ReportScheduleAsync(secondRepository, Paris, cancellation);
        var thirdHeld = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var firstHeld = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var firstEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        fixture.Api.HoldSchedule = id =>
        {
            if (id == firstRepository.RepositoryId) firstEntered.TrySetResult();
            return id switch
            {
                "repo-3" => thirdHeld.Task,
                "repo-1" => firstHeld.Task,
                _ => Task.CompletedTask,
            };
        };

        var third = fixture.Engine.ReportScheduleAsync(thirdRepository, Paris, cancellation);
        var firstPaused = fixture.Engine.ReportScheduleAsync(firstRepository with { SchedulePaused = true }, Paris, cancellation);
        var secondPaused = fixture.Engine.ReportScheduleAsync(secondRepository with { SchedulePaused = true }, Paris, cancellation);
        thirdHeld.SetResult();
        await firstEntered.Task.WaitAsync(cancellation);
        var secondReverted = fixture.Engine.ReportScheduleAsync(secondRepository, Paris, cancellation);
        firstHeld.SetResult();
        await Task.WhenAll(third, firstPaused, secondPaused, secondReverted);

        Assert.Equal(
            [("repo-1", false), ("repo-2", false), ("repo-3", false), ("repo-1", true)],
            fixture.Api.Schedules.Select(schedule => (schedule.RepositoryId, schedule.Report.Paused)));
    }

    [Fact]
    public async Task ReportsNothingWithoutARepositoryOrASession()
    {
        var fixture = new EngineFixture();
        await fixture.Engine.ReportScheduleAsync(EngineFixture.Config with { RepositoryId = null }, Paris, TestContext.Current.CancellationToken);
        fixture.Secrets.Delete(SecretKey.AccessToken);
        await fixture.Engine.ReportScheduleAsync(EngineFixture.Config, Paris, TestContext.Current.CancellationToken);

        Assert.Empty(fixture.Api.Schedules);
    }
}
