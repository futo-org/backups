using System.Net;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Tests;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Tests;

public sealed partial class OperationCommandTests : IAsyncLifetime
{
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("futo-operations-");
    private readonly Profile profile;
    private readonly FakeEngine engine = new();
    private readonly HttpClient http = new(new FakeDiscoveryHandler(HttpStatusCode.OK));
    private readonly CancellationTokenSource cancel = new();
    private readonly DateTimeOffset now = new(2026, 12, 18, 15, 10, 0, TimeSpan.Zero);
    private readonly List<ResticInvocation> invocations = [];
    private bool realEngine;
    private bool cancelRestore;
    private int cancelSnapshotRead;
    private CancellationToken snapshotReadToken;
    private int opened;
    private int awake;
    private AuthInfo? accountInfo;

    public OperationCommandTests()
    {
        profile = new Profile(Path.Combine(root.FullName, "state"), Path.Combine(root.FullName, "cache"), Path.Combine(root.FullName, "run"));
    }

    public async ValueTask InitializeAsync()
    {
        PrivateStorage.EnsureDirectory(profile.StateDirectory);
        PrivateStorage.EnsureDirectory(profile.PrivateDirectory);
        PrivateStorage.EnsureDirectory(profile.BackupsDirectory);
        PrivateStorage.EnsureDirectory(profile.BackupDirectory("system"));
        var config = AppConfig.Defaults("test-pc", ServerDefaults.Home, profile.Desktop) with
        {
            AccountId = "user-1",
            RepositoryId = AppWorld.RepositoryId,
            Folders = ["/srv"],
            Excludes = [],
            TelemetryConsentedAt = now,
            RecoveryKeyConfirmedAt = now,
            OnboardingCompletedAt = now,
        };
        profile.Store("system").Save(config);
        await MachineSettings.From(config).SaveAsync(profile);
        var secrets = profile.OpenSecrets();
        secrets.Set(SecretKey.MasterKey, EngineFixture.MasterKey);
        secrets.Set(SecretKey.AccessToken, "private-access-token");
    }

    public ValueTask DisposeAsync()
    {
        cancel.Dispose();
        http.Dispose();
        root.Delete(recursive: true);
        return ValueTask.CompletedTask;
    }

    private InstanceServices Build(Profile paths, InstancePlatform platform, LinuxSecretStore secrets)
    {
        opened++;
        platform.Diagnostics = new Platform.LinuxDiagnosticReport(null, () => ["CLI diagnostic marker /private/backup/folder"]);
        platform.InhibitSleep = () =>
        {
            awake++;
            return new SleepHold(() => awake--);
        };
        var account = new FakeAccount(secrets);
        if (accountInfo is { } info) account.Me = () => Task.FromResult(info);
        engine.Secrets = secrets;
        if (!realEngine) return new(engine, account);
        var fixture = new EngineFixture(paths.TemporaryDirectory, platform.Desktop, environment => environment with
        {
            Secrets = secrets,
            CacheDirectory = Path.Combine(paths.CacheDirectory, "restic"),
        });
        fixture.Restic.Handler = InvokeAsync;
        return new(fixture.Engine, account);
    }

    private sealed class SleepHold(Action release) : IDisposable
    {
        public void Dispose() => release();
    }

    private async Task<ResticResult> InvokeAsync(ResticInvocation invocation, Action<string>? progress, CancellationToken cancellation)
    {
        await Task.Yield();
        cancellation.ThrowIfCancellationRequested();
        invocations.Add(invocation);
        var args = invocation.Arguments;
        if (args[0] == "snapshots" && invocations.Count(item => item.Arguments[0] == "snapshots") == cancelSnapshotRead)
        {
            snapshotReadToken = cancellation;
            cancel.Cancel();
            cancellation.ThrowIfCancellationRequested();
        }

        var result = args[0] switch
        {
            "snapshots" => """[{"id":"abc123456","short_id":"abc123","time":"2026-12-17T18:00:00Z","paths":["/srv"],"hostname":"test-pc"}]""",
            "ls" => """
                {"message_type":"node","name":"srv","type":"dir","path":"/srv"}
                {"message_type":"node","name":"note.txt","type":"file","path":"/srv/note.txt","size":4}
                """,
            _ => string.Empty,
        };
        if (args[0] == "restore")
        {
            if (cancelRestore)
            {
                cancel.Cancel();
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellation);
            }

            var staging = args[args.ToList().IndexOf("--target") + 1];
            await File.WriteAllTextAsync(Path.Combine(staging, "note.txt"), "data", cancellation);
        }

        return new ResticResult(0, result, string.Empty);
    }

    private async Task<Reply> RunAsync(string[] args, Action<TerminalCapture>? configure = null, uint user = 0)
    {
        using var terminal = new TerminalCapture();
        configure?.Invoke(terminal);
        var diagnostics = new MachineDiagnostics(profile, (_, _, _) => throw new InvalidOperationException(),
            () => throw new InvalidOperationException(), new Discovery(http));
        var host = new AccountHost(profile, "test-pc", false, new Random(7), TimeProvider.System, Build);
        var app = new CliApp(terminal, () => user, "1.2.3", diagnostics, host);
        var exit = await app.RunAsync(args, cancel.Token);
        var reply = new Reply(exit, terminal.Output.ToString()!, terminal.Error.ToString()!);
        Assert.DoesNotContain("private-access-token", reply.Output + reply.Error, StringComparison.Ordinal);
        return reply;
    }

    private sealed record Reply(int Exit, string Output, string Error)
    {
        public JsonElement[] Documents => Output.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(line =>
        {
            using var document = JsonDocument.Parse(line);
            return document.RootElement.Clone();
        }).ToArray();

        public JsonElement Result => Documents[^1].GetProperty("result");
    }

    private AppConfig Config => ProfileState.Load(profile).Config!;

    [Fact]
    public async Task RefusesNonRootMissingAndUnconfiguredBackupsBeforeOpeningTheEngine()
    {
        Assert.Equal(2, (await RunAsync(["run"], user: 1000)).Exit);
        var missing = await RunAsync(["--json", "-b", "other", "run"]);
        Assert.Equal(7, missing.Exit);
        Assert.Equal("not-found", Assert.Single(missing.Documents).GetProperty("error").GetProperty("code").GetString());
        File.Delete(profile.MachineFile);
        Assert.Equal(3, (await RunAsync(["run"])).Exit);
        Assert.Equal(0, opened);
    }

    [Fact]
    public async Task TransferFinishesBeforePruningAndHistoryKeepsTheSourceAndName()
    {
        engine.Backup = async _ =>
        {
            engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.688), new UploadSpeed()));
            await Task.Yield();
            engine.Reporting!(new EngineActivity.Pruning());
            await Task.Yield();
            return new RunRecord
            {
                Status = BackupStatus.Complete,
                StartedAt = now,
                FinishedAt = now.AddMinutes(2),
                ReadMode = BackupReadMode.HelperMissing,
            };
        };
        var reply = await RunAsync(["run"]);
        Assert.Equal(0, reply.Exit);
        Assert.Contains("backing-up  100%\npruning", reply.Error, StringComparison.Ordinal);
        Assert.Equal(2, reply.Error.Split("100%", StringSplitOptions.None).Length);
        Assert.Contains("system  backup  complete", reply.Output, StringComparison.Ordinal);
        Assert.Contains("live files", reply.Output, StringComparison.Ordinal);
        var history = await RunAsync(["history", "--json"]);
        var entry = Assert.Single(history.Result.EnumerateArray());
        Assert.Equal("system", entry.GetProperty("backup").GetString());
        Assert.Equal("helper-missing", entry.GetProperty("readMode").GetString());
        Assert.Equal(now.AddMinutes(2), entry.GetProperty("finishedAt").GetDateTimeOffset());
        var human = await RunAsync(["history"]);
        Assert.Equal(reply.Output, human.Output);
    }

    [Fact]
    public async Task RunStreamsProgressThenOneResultAndHistoryReadsTheSavedRecord()
    {
        engine.Backup = async cancellation =>
        {
            Assert.Equal(1, awake);
            engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.427), new UploadSpeed()));
            await Task.Yield();
            cancellation.ThrowIfCancellationRequested();
            return new RunRecord { Status = BackupStatus.Warn, StartedAt = now, FinishedAt = now.AddMinutes(1) };
        };
        var reply = await RunAsync(["--json", "run", "-b", "system"]);
        Assert.Equal(8, reply.Exit);
        Assert.Equal(0, awake);
        var lines = reply.Documents;
        Assert.True(lines.Length >= 2);
        Assert.All(lines[..^1], item => Assert.Equal("progress", item.GetProperty("event").GetString()));
        Assert.Contains(lines, item => item.TryGetProperty("percent", out var value) && value.GetDouble() == 42.7);
        Assert.Equal("warn", reply.Result.GetProperty("status").GetString());
        Assert.Equal("backup", reply.Result.GetProperty("kind").GetString());
        var history = await RunAsync(["history", "--limit", "1", "--json"]);
        Assert.Equal(0, history.Exit);
        Assert.Equal("warn", Assert.Single(history.Result.EnumerateArray()).GetProperty("status").GetString());
        Assert.Null(Config.ActiveRunStartedAt);
    }

    [Fact]
    public async Task CancellationDuringAManualRunReleasesTheHoldAndPersistsACancelledResult()
    {
        engine.Backup = async token =>
        {
            cancel.Cancel();
            await Task.Delay(Timeout.InfiniteTimeSpan, token);
            throw new InvalidOperationException();
        };

        var reply = await RunAsync(["run", "--json"]);
        Assert.Equal(9, reply.Exit);
        Assert.Equal("cancelled", reply.Result.GetProperty("status").GetString());
        Assert.Equal(BackupStatus.Cancelled, Config.LastRun!.Status);
        Assert.Equal(0, awake);
    }

    [Theory]
    [InlineData("private-access-token")]
    [InlineData(EngineFixture.MasterKey)]
    public async Task DiagnosticsNeverEchoCredentialsFromAnEngineErrorOrHistory(string credential)
    {
        engine.Backup = _ => throw new IOException($"Failed to back up: {credential}");
        var failure = await RunAsync(["run", "--json"]);
        Assert.Equal(1, failure.Exit);
        Assert.DoesNotContain(credential, failure.Output + failure.Error, StringComparison.Ordinal);
        var history = await RunAsync(["history"]);
        Assert.Equal(0, history.Exit);
        Assert.DoesNotContain(credential, history.Output + history.Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SettingsSurviveReopeningTheProfileAndOnlyMachineSettingsAreOverlaid()
    {
        Assert.Equal(0, (await RunAsync(["settings", "throttle", "100", "--quiet-hours", "22:00-07:00"])).Exit);
        Assert.Equal(0, (await RunAsync(["settings", "upload-connections", "4"])).Exit);
        Assert.Equal(0, (await RunAsync(["settings", "read-concurrency", "8"])).Exit);
        Assert.Equal(0, (await RunAsync(["settings", "disk-snapshots", "off"])).Exit);
        var view = (await RunAsync(["settings", "show", "--json"])).Result;
        Assert.Equal(102400, view.GetProperty("bytesPerSecond").GetInt64());
        Assert.Equal("22:00-07:00", view.GetProperty("quietHours").GetString());
        Assert.Equal(4, view.GetProperty("uploadConnections").GetInt32());
        Assert.Equal(8, view.GetProperty("readConcurrency").GetInt32());
        Assert.False(view.GetProperty("diskSnapshots").GetBoolean());
        Assert.Equal(MachineSettings.From(Config), MachineSettings.Load(profile));
        Assert.Equal(0, (await RunAsync(["settings", "throttle", "off"])).Exit);
        Assert.Equal(0, (await RunAsync(["settings", "read-concurrency", "auto"])).Exit);
        Assert.Null(Config.ReadConcurrency);
        Assert.Equal(Throttle.Unthrottled, Config.Throttle);
    }

    [Fact]
    public async Task ScheduleAndPauseAreIndependentAndDoNotStartABackup()
    {
        Assert.Equal(0, (await RunAsync(["pause"])).Exit);
        var schedule = await RunAsync(["schedule", "weekly@thu@03:15", "--json"]);
        Assert.True(schedule.Result.GetProperty("paused").GetBoolean());
        Assert.Equal("weekly@thu@03:15", schedule.Result.GetProperty("schedule").GetString());
        Assert.Equal(0, (await RunAsync(["resume"])).Exit);
        Assert.False(Config.SchedulePaused);
        Assert.Equal(Schedule.Weekly(DayOfWeek.Thursday, 3, 15), Config.Schedule);
        Assert.Empty(engine.BackedUp);
    }

    [Fact]
    public async Task FolderAndExclusionChangesAreVisibleToTheNextInvocation()
    {
        var folder = Directory.CreateDirectory(Path.Combine(root.FullName, "new files")).FullName;
        Assert.Equal(0, (await RunAsync(["folders", "add", folder])).Exit);
        Assert.Contains(folder, Config.Folders);
        Assert.Equal(0, (await RunAsync(["excludes", "add", "*.bak", "*.tmp"])).Exit);
        var listed = await RunAsync(["excludes", "--json"]);
        Assert.Contains(listed.Result.EnumerateArray(), value => value.GetString() == "*.bak");
        Assert.Equal(0, (await RunAsync(["excludes", "remove", "*.bak"])).Exit);
        Assert.DoesNotContain("*.bak", Config.Excludes);
        Assert.Equal(0, (await RunAsync(["excludes", "reset"])).Exit);
        Assert.Contains("*.tmp", Config.Excludes);
        Assert.Equal(0, (await RunAsync(["folders", "remove", folder])).Exit);
        Assert.Equal(["/srv"], Config.Folders);
    }

    [Fact]
    public async Task SupportRunClosesTheLogWithTheRedactedLinuxReportBeforeReturning()
    {
        Assert.Equal(0, (await RunAsync(["support", "on", "--runs=1"])).Exit);
        Assert.Equal(0, (await RunAsync(["run"])).Exit);
        var file = Assert.Single(Directory.EnumerateFiles(profile.BackupDirectory("system"), "*.ndjson", SearchOption.AllDirectories));
        var log = await File.ReadAllTextAsync(file, TestContext.Current.CancellationToken);
        Assert.Contains("FUTO Backups diagnostic report", log, StringComparison.Ordinal);
        Assert.Contains("CLI diagnostic marker", log, StringComparison.Ordinal);
        Assert.DoesNotContain("/private/backup/folder", log, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SupportLoggingRequiresExplicitConsentForPathsAndSharing()
    {
        var local = await RunAsync(["support", "on", "--json"]);
        Assert.Equal(1, local.Result.GetProperty("runsRemaining").GetInt32());
        Assert.False(local.Result.GetProperty("includePaths").GetBoolean());
        Assert.False(local.Result.GetProperty("shareWithFuto").GetBoolean());
        Assert.Equal(0, (await RunAsync(["support", "on", "--runs=3", "--include-paths", "--share-with-futo"])).Exit);
        Assert.Equal(3, Config.SupportModeRunsRemaining);
        Assert.True(Config.SupportModeIncludesPaths);
        Assert.True(Config.SupportModeShareWithFuto);
        Assert.Equal(0, (await RunAsync(["support", "off"])).Exit);
        Assert.Null(Config.SupportModeRunsRemaining);
        Assert.Null(Config.SupportModeIncludesPaths);
        Assert.Null(Config.SupportModeShareWithFuto);
    }

    [Theory]
    [InlineData("settings read-concurrency 5")]
    [InlineData("settings throttle 0")]
    [InlineData("schedule cron@*")]
    [InlineData("retention forever")]
    [InlineData("support on --runs 21")]
    [InlineData("history --limit=0")]
    public async Task InvalidInputsDoNotChangeSettings(string input)
    {
        var before = Config;
        var result = await RunAsync([.. input.Split(' '), "--json"]);
        Assert.Equal(2, result.Exit);
        Assert.Equal("usage", Assert.Single(result.Documents).GetProperty("error").GetProperty("code").GetString());
        Assert.Equal(before.Schedule, Config.Schedule);
        Assert.Equal(before.SnapshotRetention, Config.SnapshotRetention);
        Assert.Equal(before.SupportModeRunsRemaining, Config.SupportModeRunsRemaining);
        Assert.Equal(MachineSettings.From(before), MachineSettings.Load(profile));
    }

    [Fact]
    public async Task RetentionRequiresConfirmationEvenInJsonMode()
    {
        var refused = await RunAsync(["retention", "15d", "--json"]);
        Assert.Equal(4, refused.Exit);
        Assert.Equal(SnapshotRetention.Standard, Config.SnapshotRetention);
        var allowed = await RunAsync(["retention", "15d", "--yes", "--json"]);
        Assert.Equal(0, allowed.Exit);
        Assert.Equal("15d", allowed.Result.GetProperty("preset").GetString());
        Assert.Equal(RetentionPreset.Days15.Retention(), Config.SnapshotRetention);
    }

    [Fact]
    public async Task KeyShowPromptsAndNeverIncludesSecretsInJsonOrErrors()
    {
        var refused = await RunAsync(["key", "show"], terminal =>
        {
            terminal.Interactive = true;
            terminal.Lines.Enqueue("n");
        });
        Assert.Equal(4, refused.Exit);
        Assert.Contains(profile.SecretsFile, refused.Error, StringComparison.Ordinal);
        Assert.Empty(refused.Output);
        var json = await RunAsync(["key", "show", "--yes", "--json"]);
        Assert.Equal(4, json.Exit);
        var revealed = await RunAsync(["key", "show", "--yes"]);
        Assert.Equal(0, revealed.Exit);
        Assert.Equal(EngineFixture.MasterKey, RepositoryKeys.NormalizedMasterKey(revealed.Output));
        Assert.Contains(profile.SecretsFile, revealed.Error, StringComparison.Ordinal);
        foreach (var line in RepositoryKeys.DisplayLines(EngineFixture.MasterKey))
        {
            Assert.DoesNotContain(line, refused.Error + json.Output + json.Error + revealed.Error, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task KeyVerifyReadsOnlyHiddenInputAndDoesNotChangeSecrets()
    {
        var before = File.ReadAllBytes(profile.SecretsFile);
        var reply = await RunAsync(["key", "verify"], terminal =>
        {
            terminal.Interactive = true;
            terminal.Hidden = () => EngineFixture.MasterKey;
        });
        Assert.Equal(0, reply.Exit);
        Assert.DoesNotContain(EngineFixture.MasterKey, reply.Output + reply.Error, StringComparison.Ordinal);
        Assert.Equal(4, (await RunAsync(["key", "verify", "--non-interactive"])).Exit);
        Assert.Equal(before, File.ReadAllBytes(profile.SecretsFile));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    public async Task CancellingDuringStartupOrTheExplicitRefreshReachesResticAndReleasesTheLock(int read)
    {
        realEngine = true;
        cancelSnapshotRead = read;
        var reply = await RunAsync(["snapshots", "--json"]);
        Assert.True(snapshotReadToken.IsCancellationRequested);
        Assert.Equal(9, reply.Exit);
        Assert.DoesNotContain("abc123456", reply.Output, StringComparison.Ordinal);
        using var held = await ProfileLock.AcquireAsync(profile, "0", TimeProvider.System, () => { }, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task BrowseAndRestoreUseTheSelectedSnapshotAndNeverOverwriteAnExistingFile()
    {
        realEngine = true;
        var snapshots = await RunAsync(["snapshots", "--json"]);
        Assert.Equal(0, snapshots.Exit);
        Assert.Equal("abc123456", Assert.Single(snapshots.Result.EnumerateArray()).GetProperty("id").GetString());
        var listing = await RunAsync(["ls", "abc", "/srv", "--json"]);
        Assert.Equal(0, listing.Exit);
        Assert.Equal("/srv/note.txt", Assert.Single(listing.Result.EnumerateArray()).GetProperty("path").GetString());
        var existing = Path.Combine(root.FullName, "note.txt");
        await File.WriteAllTextAsync(existing, "keep", TestContext.Current.CancellationToken);
        var restore = await RunAsync(["restore", "latest", "--target", root.FullName, "--path", "/srv/note.txt", "--json"]);
        Assert.Equal(0, restore.Exit);
        var target = Assert.Single(restore.Result.GetProperty("restored").EnumerateArray()).GetString();
        Assert.NotEqual(existing, target);
        Assert.Equal("keep", await File.ReadAllTextAsync(existing, TestContext.Current.CancellationToken));
        Assert.Equal("data", await File.ReadAllTextAsync(target!, TestContext.Current.CancellationToken));
        var args = Assert.Single(invocations, item => item.Arguments[0] == "restore").Arguments;
        Assert.Contains("abc123456:/srv", args);
        Assert.Contains("never", args);
    }

    [Fact]
    public async Task CancelledFileRestoreCleansUpStagingAndRecordsTheCancellation()
    {
        realEngine = true;
        cancelRestore = true;
        var target = Directory.CreateDirectory(Path.Combine(root.FullName, "restore"));
        var result = await RunAsync(["restore", "latest", "--target", target.FullName, "--path", "/srv/note.txt", "--json"]);
        Assert.Equal(9, result.Exit);
        Assert.Equal("cancelled", result.Result.GetProperty("status").GetString());
        Assert.Equal(BackupStatus.Cancelled, Assert.Single(Config.Runs!).Status);
        Assert.Empty(target.GetFileSystemInfos());
    }

    [Fact]
    public async Task OverlappingSelectionsRestoreTheContainingFolderOnlyOnce()
    {
        realEngine = true;
        var target = Directory.CreateDirectory(Path.Combine(root.FullName, "restore"));
        var result = await RunAsync(["restore", "latest", "--target", target.FullName,
            "--path", "/srv/note.txt", "--path", "/srv", "--path", "/srv/", "--json"]);
        Assert.Equal(0, result.Exit);
        Assert.Single(invocations, invocation => invocation.Arguments[0] == "restore");
        Assert.Equal(Path.Combine(target.FullName, "srv"), Assert.Single(result.Result.GetProperty("restored").EnumerateArray()).GetString());
        Assert.Equal("data", await File.ReadAllTextAsync(Path.Combine(target.FullName, "srv", "note.txt"), TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ResolvesAllRequestedPathsBeforeStartingARestore()
    {
        realEngine = true;
        var restore = await RunAsync(["restore", "latest", "--target", root.FullName,
            "--path", "/srv/note.txt", "--path", "/srv/missing.txt", "--json"]);
        Assert.Equal(7, restore.Exit);
        Assert.DoesNotContain(invocations, item => item.Arguments[0] == "restore");
        Assert.Empty(Config.Runs ?? []);
        Assert.Single(invocations, invocation => invocation.Arguments[0] == "ls");
    }
}
