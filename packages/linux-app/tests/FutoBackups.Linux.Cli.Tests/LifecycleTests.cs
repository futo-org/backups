using System.Net;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class LifecycleTests : IDisposable
{
    private const string Token = "session-private";
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("futo-lifecycle-");
    private readonly TerminalCapture terminal = new();
    private readonly HttpClient http = new(new FakeDiscoveryHandler(HttpStatusCode.OK));
    private readonly CancellationTokenSource cancellation = new();
    private readonly Profile profile;
    private readonly List<RemoteRepository> remote = [];
    private readonly FakeEngine engine = new() { StoredKey = null };
    private readonly List<string> checks = [];
    private readonly FakeAccount account;
    private readonly PollClock clock = new();
    private string owner = "user-1";
    private string connection = "here";
    private string Output => terminal.Output.ToString()!;
    private string Error => terminal.Error.ToString()!;
    private string? Key => profile.OpenSecrets().Get(SecretKey.MasterKey);
    private string? Session => profile.OpenSecrets().Get(SecretKey.AccessToken);

    public LifecycleTests()
    {
        profile = new(Path.Join(root.FullName, "state"), Path.Join(root.FullName, "cache"), Path.Join(root.FullName, "run"));
        account = new FakeAccount(profile.OpenSecrets())
        {
            IssuedToken = Token,
            Me = () => Task.FromResult(new AuthInfo(owner, "Test", "test@example.invalid", connection)),
            Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>(remote.ToArray()),
            DeleteConnection = _ => Task.CompletedTask,
        };
        engine.SnapshotList = [new("snapshot", "short", DateTimeOffset.UnixEpoch, [root.FullName], "device", [], null, null, null)];
        engine.KeyOpens = (id, key) =>
        {
            checks.Add(id);
            return key == EngineFixture.MasterKey;
        };
        terminal.Input = EngineFixture.MasterKey;
    }

    private sealed class PollClock : TimeProvider
    {
        public Action? Poll { get; set; }
        public Action? LockWait { get; set; }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            if (dueTime == BackupDeletion.DefaultPollInterval) Poll?.Invoke();
            else LockWait?.Invoke();
            return new Timer(callback, state, TimeSpan.Zero, Timeout.InfiniteTimeSpan);
        }
    }

    public void Dispose()
    {
        terminal.Dispose();
        cancellation.Dispose();
        http.Dispose();
        root.Delete(recursive: true);
    }

    private InstanceServices Services(Profile paths, InstancePlatform platform, LinuxSecretStore secrets)
    {
        platform.InhibitSleep = () => new MemoryStream();
        engine.Secrets = secrets;
        engine.StoredKey = secrets.Get(SecretKey.MasterKey);
        return new(engine, account);
    }

    private async Task ExpectAsync(int expected, params string[] args)
    {
        var diagnostics = new MachineDiagnostics(profile, (_, _, _) => throw new InvalidOperationException(),
            () => throw new InvalidOperationException(), new Discovery(http));
        var host = new AccountHost(profile, "device", false, new Random(2), clock, Services);
        var exit = await new CliApp(terminal, () => 0, "1.0", diagnostics, host).RunAsync(args, cancellation.Token);
        Assert.DoesNotContain(Token, Output + Error, StringComparison.Ordinal);
        Assert.DoesNotContain(EngineFixture.MasterKey, Output + Error, StringComparison.OrdinalIgnoreCase);
        Assert.True(exit == expected, $"Exit {exit}, expected {expected}. {Output} {Error}");
    }

    private async Task ConfigureAsync(params string[] names)
    {
        var date = DateTimeOffset.UnixEpoch;
        var config = AppConfig.Defaults("device", ServerDefaults.Home, profile.Desktop) with
        {
            AccountId = owner,
            TelemetryConsentedAt = date,
            RecoveryKeyConfirmedAt = date,
            OnboardingCompletedAt = date,
            Folders = [root.FullName],
        };
        PrivateStorage.EnsureDirectory(profile.StateDirectory);
        PrivateStorage.EnsureDirectory(profile.PrivateDirectory);
        await MachineSettings.From(config).SaveAsync(profile);
        account.Secrets.Set(SecretKey.AccessToken, Token);
        account.Secrets.Set(SecretKey.MasterKey, EngineFixture.MasterKey);
        foreach (var name in names)
        {
            var id = "repo-" + name;
            remote.Add(new(id, name, false, connection, "linux"));
            profile.Store(name).Save(config with { RepositoryId = id });
        }
    }

    private Task ReconnectAsync(int exit = ExitCode.Done) =>
        ExpectAsync(exit, "setup", "--json", "--accept-telemetry", "--reconnect-existing", "--import-key-file=-");

    [Fact]
    public void HelpListsLifecycleCommandsAndFlags()
    {
        var help = string.Join(Environment.NewLine, HumanRenderer.HelpLines());
        foreach (var option in new[] { "backup remove NAME", "--keep-remote", "backup rename OLD NEW", "unlink", "--reconnect-existing" })
        {
            Assert.Contains(option, help, StringComparison.Ordinal);
        }
    }

    [Theory]
    [InlineData("backup remove")]
    [InlineData("backup remove ../a")]
    [InlineData("backup remove a --keep-remote=yes")]
    [InlineData("backup remove a -b b")]
    [InlineData("backup remove a --all")]
    [InlineData("backup rename a")]
    [InlineData("backup rename a ../b")]
    [InlineData("backup rename a b --keep-remote")]
    [InlineData("backup add a --keep-remote")]
    [InlineData("unlink -b a")]
    [InlineData("unlink a")]
    [InlineData("login --reconnect-existing")]
    [InlineData("setup --reconnect-existing --save-key-to key")]
    public void InvalidLifecycleSyntaxIsRejected(string input) =>
        Assert.NotNull(CommandLine.Parse(input.Split(' ')).Error);

    [Fact]
    public async Task BrowserEventPrecedesPollingAndOnlyTheSelectedBackupGoes()
    {
        await ConfigureAsync("data", "mail");
        var sibling = File.ReadAllBytes(profile.Store("mail").FilePath);
        clock.Poll = () =>
        {
            Assert.True(File.Exists(profile.Store("data").FilePath));
            using var ticket = JsonDocument.Parse(Output);
            Assert.Equal("confirmInBrowser", ticket.RootElement.GetProperty("event").GetString());
            Assert.Equal("https://futo.cloud/ticket", ticket.RootElement.GetProperty("url").GetString());
            Assert.Contains("https://futo.cloud/ticket", Error, StringComparison.Ordinal);
            remote.RemoveAt(0);
        };
        await ExpectAsync(ExitCode.Done, "backup", "remove", "data", "--yes", "--json");
        Assert.Equal((TicketActions.DeleteRepository, "repo-data"), Assert.Single(account.Tickets));
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        Assert.Equal(sibling, File.ReadAllBytes(profile.Store("mail").FilePath));
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Equal(Token, Session);
    }

    [Fact]
    public async Task LastRemovalDeletesOnlyTheVerifiedEmptyConnection()
    {
        await ConfigureAsync("data");
        remote.Add(new("other", "other", false, "elsewhere", "linux"));
        clock.Poll = () => remote.RemoveAt(0);
        await ExpectAsync(ExitCode.Done, "backup", "remove", "data");
        Assert.Single(account.Tickets);
        Assert.Equal([connection], account.ConnectionDeletions);
        Assert.Equal("other", Assert.Single(remote).Id);
        Assert.False(File.Exists(profile.MachineFile));
        Assert.False(File.Exists(profile.SecretsFile));
        Assert.False(Directory.Exists(profile.CacheDirectory));
        Assert.Empty(ProfileState.Load(profile).Backups);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SharedConnectionAndKeySurviveUnknownOrRacingRepository(bool race)
    {
        await ConfigureAsync("data");
        var gui = new RemoteRepository("gui", "desktop", false, connection, "linux");
        if (!race) remote.Add(gui);
        clock.Poll = () => remote.RemoveAt(0);
        account.DeleteConnection = _ =>
        {
            remote.Add(gui);
            throw new YuccaApiException("refused", 400, Token, new Dictionary<string, IEnumerable<string>>(), null);
        };
        await ExpectAsync(ExitCode.Warnings, "backup", "remove", "data", "--json");
        if (race) Assert.Equal([connection], account.ConnectionDeletions);
        else Assert.Empty(account.ConnectionDeletions);
        Assert.Contains("desktop", Output, StringComparison.Ordinal);
        Assert.Empty(ProfileState.Load(profile).Backups);
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Equal(Token, Session);

        using var held = await ProfileLock.AcquireAsync(profile, null, clock, () => { }, TestContext.Current.CancellationToken);
        clock.LockWait = held.Dispose;
        await ReconnectAsync();
        Assert.Contains(Text.CliWaitingForAnotherCommand, Error, StringComparison.Ordinal);
        Assert.Equal("gui", ProfileState.Load(profile).Config!.RepositoryId);
        Assert.Empty(engine.Imports);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("foreign")]
    [InlineData("type")]
    [InlineData("duplicate")]
    [InlineData("account")]
    public async Task MismatchNeverIssuesATicketOrDeletesAConnection(string problem)
    {
        await ConfigureAsync("mail");
        switch (problem)
        {
            case "missing": remote.Clear(); break;
            case "foreign": connection = "elsewhere"; break;
            case "type": remote[0] = remote[0] with { ConnectionType = "other" }; break;
            case "duplicate": remote.Add(remote[0]); break;
            case "account": owner = "different"; break;
        }

        await ExpectAsync(problem == "account" ? ExitCode.InputNeeded : ExitCode.Failed, "backup", "remove", "mail", "--yes");
        Assert.Empty(account.Tickets);
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheTargetMustStillBelongToThisDeviceWhenTheTicketIsRequested(bool disappeared)
    {
        await ConfigureAsync("mail");
        account.Repositories = () =>
        {
            if (account.RepositoryListings == 2)
            {
                if (disappeared) remote.Clear();
                else remote[0] = remote[0] with { ConnectionId = "elsewhere" };
            }

            return Task.FromResult<IReadOnlyList<RemoteRepository>>(remote.ToArray());
        };
        await ExpectAsync(ExitCode.Failed, "backup", "remove", "mail", "--yes");
        Assert.Empty(account.Tickets);
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    [Fact]
    public async Task CancellingAnUnconfirmedTicketLeavesLocalStateUntouched()
    {
        await ConfigureAsync("data");
        account.TicketReply = () =>
        {
            cancellation.Cancel();
            return Task.FromResult(new Uri("https://example.invalid/ticket"));
        };
        await ExpectAsync(ExitCode.Cancelled, "backup", "remove", "data", "--yes");
        Assert.Equal("data", ProfileState.Load(profile).Name);
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    [Fact]
    public async Task FailedConnectionCleanupCanBeFinishedLocally()
    {
        await ConfigureAsync("data");
        clock.Poll = remote.Clear;
        account.DeleteConnection = _ => throw new HttpRequestException(Token);
        await ExpectAsync(ExitCode.Failed, "backup", "remove", "data");
        Assert.Contains("--keep-remote", Error, StringComparison.Ordinal);
        await ExpectAsync(ExitCode.Done, "backup", "remove", "data", "--keep-remote");
        Assert.Single(account.Tickets);
        Assert.Null(ProfileState.Load(profile).Machine);
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    [Fact]
    public async Task KeepingRemoteWorksOfflineEvenForTheLastBackup()
    {
        await ConfigureAsync("data", "mail");
        account.Secrets.Delete(SecretKey.AccessToken);
        await ExpectAsync(ExitCode.Done, "backup", "remove", "data", "--keep-remote");
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        await ExpectAsync(ExitCode.Done, "backup", "remove", "mail", "--keep-remote");
        Assert.Empty(account.Clients);
        Assert.Equal(2, remote.Count);
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Null(ProfileState.Load(profile).Config!.RepositoryId);
    }

    [Fact]
    public async Task RenamePreservesHistoryAndRollsBackAConflictingMove()
    {
        await ConfigureAsync("data", "mail");
        var original = File.ReadAllBytes(profile.Store("data").FilePath);
        await ExpectAsync(ExitCode.Usage, "backup", "rename", "data", "mail");
        Assert.Empty(account.Updates);
        account.UpdateReply = repo =>
        {
            if (repo.Name == "busy") Directory.CreateDirectory(profile.BackupDirectory("busy"));
            return Task.FromResult(repo);
        };
        await ExpectAsync(ExitCode.Storage, "backup", "rename", "data", "busy");
        Assert.Equal(["busy", "data"], account.Updates.Select(update => update.Name));
        Directory.Delete(profile.BackupDirectory("busy"));
        await ExpectAsync(ExitCode.Done, "backup", "rename", "data", "logs");
        Assert.Equal(original, File.ReadAllBytes(profile.Store("logs").FilePath));
        Assert.Equal("repo-data", ProfileState.Load(profile).Select("logs").Config.RepositoryId);
        Assert.False(Directory.Exists(profile.BackupDirectory("data")));
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    private RunEntry RecordSupportLog()
    {
        var store = profile.Store("data");
        var directory = new LocalFiles(store.FilePath, profile.CacheDirectory).SupportLogDirectory;
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, "backup.ndjson");
        File.WriteAllText(path, "diagnostics");
        var run = new RunEntry(RunKind.Backup, BackupStatus.Complete, DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch,
            SupportLog: path, SupportCode: "code");
        var config = ProfileState.Load(profile).Select("data").Config;
        store.Save(config with
        {
            Host = "original-host",
            Runs = [
                run,
                run with { SupportLog = Path.Combine(profile.BackupDirectory("database"), "other.ndjson") },
                run with { SupportLog = Path.Combine(directory, "..", "..", "outside.ndjson") },
                run with { SupportLog = null },
            ],
        });
        return run;
    }

    [Fact]
    public async Task RenameUpdatesOnlySupportLogsInsideTheBackupDirectory()
    {
        await ConfigureAsync("data");
        var run = RecordSupportLog();
        var before = ProfileState.Load(profile).Config!.Runs!;

        await ExpectAsync(ExitCode.Done, "backup", "rename", "data", "logs");

        var store = profile.Store("logs");
        Assert.Equal(CliConstants.PrivateFileMode, File.GetUnixFileMode(store.FilePath));
        var config = store.Load(string.Empty, ServerDefaults.Home, profile.Desktop);
        Assert.Equal("original-host", config.Host);
        var after = config.Runs!;
        var directory = new LocalFiles(store.FilePath, profile.CacheDirectory).SupportLogDirectory;
        Assert.Equal(run with { SupportLog = Path.Combine(directory, "backup.ndjson") }, after[0]);
        Assert.Equal("diagnostics", File.ReadAllText(after[0].SupportLog!));
        Assert.Equal(before.Skip(1), after.Skip(1));
        Assert.False(Directory.Exists(profile.BackupDirectory("data")));
    }

    [Fact]
    public async Task RenameRollsBackTheDirectoryAndRemoteNameWhenSavingSupportLogsFails()
    {
        await ConfigureAsync("data");
        var run = RecordSupportLog();
        var store = profile.Store("data");
        var original = File.ReadAllBytes(store.FilePath);
        using var locked = File.Open(store.FilePath + ".tmp", FileMode.CreateNew, FileAccess.Write, FileShare.None);

        await ExpectAsync(ExitCode.Storage, "backup", "rename", "data", "logs");

        Assert.Equal(["logs", "data"], account.Updates.Select(update => update.Name));
        Assert.False(Directory.Exists(profile.BackupDirectory("logs")));
        Assert.Equal(original, File.ReadAllBytes(store.FilePath));
        Assert.Equal("diagnostics", File.ReadAllText(run.SupportLog!));
    }

    [Fact]
    public async Task UnlinkRequiresConsentAndOnlyRevokesTheLocalSession()
    {
        await ConfigureAsync("data", "mail");
        await ExpectAsync(ExitCode.InputNeeded, "unlink", "--json");
        Assert.Empty(account.Clients);
        Assert.Equal(2, ProfileState.Load(profile).Backups.Count);
        await ExpectAsync(ExitCode.Done, "unlink", "--yes");
        Assert.Equal(Token, Assert.Single(account.SignedOutTokens));
        Assert.Empty(account.Tickets);
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal(2, remote.Count);
        Assert.False(File.Exists(profile.SecretsFile));
        Assert.False(File.Exists(profile.MachineFile));
        Assert.False(Directory.Exists(profile.BackupsDirectory));
        Assert.Empty(engine.BackedUp);
    }

    [Fact]
    public async Task RebuildUsesOneVerifiedKeyOnlyForThisDeviceAndPreservesWriteOnce()
    {
        remote.Add(new("other", "not-here", false, "elsewhere", "linux"));
        remote.Add(new("pad", "FUTO Devices v1-5781b8d906f5d6fc2080a407d01fef75", false, connection, "linux"));
        remote.Add(new("b", "Web App", true, connection, "linux"));
        remote.Add(new("a", "Web App", false, connection, "linux"));
        remote.Add(new("c", "../../", false, connection, "linux"));
        var file = Path.Join(root.FullName, "key");
        File.WriteAllText(file, EngineFixture.MasterKey);
        await ExpectAsync(ExitCode.Done, "setup", "--json", "--accept-telemetry", "--reconnect-existing", "--import-key-file", file);
        Assert.Contains("previous exclusions, schedule or retention", Error, StringComparison.Ordinal);
        Assert.Equal(["a", "b", "c"], checks);
        Assert.Single(engine.Imports);
        Assert.Empty(account.Updates);
        Assert.Equal(0, engine.SetUps);
        var state = ProfileState.Load(profile);
        Assert.Equal("a", state.Select("web-app").Config.RepositoryId);
        Assert.Equal("b", state.Select("web-app-2").Config.RepositoryId);
        Assert.Equal("c", state.Select("system").Config.RepositoryId);
        Assert.False(state.Select("web-app").Config.IsWriteOnce);
        Assert.True(state.Select("web-app-2").Config.IsWriteOnce);
        Assert.Equal(SnapshotRetention.KeepAll, state.Select("web-app-2").Config.SnapshotRetention);
        Assert.NotNull(state.Machine!.RecoveryKeyConfirmedAt);
        Assert.All(state.Backups, backup =>
        {
            Assert.Equal(state.Machine, MachineSettings.From(backup.Config));
            Assert.Contains(file, backup.Config.Excludes);
            Assert.Equal([root.FullName], backup.Config.Folders);
            Assert.False(backup.Config.SchedulePaused);
            Assert.NotNull(backup.Config.OnboardingCompletedAt);
            Assert.Equal(ScheduleKind.Daily, backup.Config.Schedule.Kind);
            Assert.Equal(CliConstants.PrivateFileMode, File.GetUnixFileMode(profile.Store(backup.Name).FilePath));
        });
        await ReconnectAsync();
        Assert.Single(engine.Imports);
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("never", false)]
    [InlineData("15d", true)]
    public async Task ReconnectKeepsAllSnapshotsUntilRetentionIsChosenForEachBackup(string? retention, bool ignored)
    {
        remote.Add(new("a", "data", false, connection, "linux"));
        remote.Add(new("b", "mail", false, connection, "linux"));
        string[] options = retention is null ? [] : ["--retention", retention];
        await ExpectAsync(ExitCode.Done, ["setup", "--json", "--accept-telemetry", "--reconnect-existing", "--import-key-file=-", .. options]);

        var backups = ProfileState.Load(profile).Backups;
        Assert.Equal(2, backups.Count);
        Assert.All(backups, backup => Assert.Equal(SnapshotRetention.KeepAll, backup.Config.SnapshotRetention));
        using var json = JsonDocument.Parse(Output.Split('\n', StringSplitOptions.RemoveEmptyEntries)[^1]);
        var flags = json.RootElement.GetProperty("result").GetProperty("ignored").EnumerateArray();
        Assert.Equal(ignored, flags.Any(flag => flag.GetString() == "--retention"));
    }

    [Fact]
    public async Task OneWrongKeyPreventsAnyImportAndAnEmptyConnectionNeverCreatesANewBackup()
    {
        await ReconnectAsync(ExitCode.InputNeeded);
        remote.Add(new("a", "first", false, connection, "linux"));
        remote.Add(new("b", "second", false, connection, "linux"));
        engine.KeyOpens = (id, _) => id == "a";
        await ReconnectAsync(ExitCode.InputNeeded);
        Assert.Empty(engine.Imports);
        Assert.Null(Key);
        Assert.Empty(ProfileState.Load(profile).Backups);
        Assert.Equal(0, engine.SetUps);
    }

    [Fact]
    public async Task FailureAfterVerificationIsRetryableWithoutReplacingTheStoredKey()
    {
        remote.Add(new("first", "mail", false, connection, "linux"));
        var pending = new TaskCompletionSource<IReadOnlyList<FutoBackups.ResticWrapper.Snapshot>>();
        pending.SetException(new HttpRequestException(Token));
        engine.PendingSnapshots.Enqueue(pending);
        await ReconnectAsync(ExitCode.Failed);
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Null(ProfileState.Load(profile).Machine);
        terminal.Input = RepositoryKeys.GenerateMasterKey();
        await ReconnectAsync(ExitCode.InputNeeded);
        Assert.Equal(EngineFixture.MasterKey, Key);
        terminal.Input = EngineFixture.MasterKey;
        await ReconnectAsync();
        Assert.Single(engine.Imports);
        Assert.Equal("first", ProfileState.Load(profile).Config!.RepositoryId);
    }

    [Fact]
    public async Task InteractiveCollisionAsksForAnotherHostAndSignsInAgain()
    {
        remote.Add(new("old", "desktop", false, "here", "linux"));
        terminal.Interactive = true;
        terminal.Lines.Enqueue("nope");
        terminal.Lines.Enqueue("No");
        terminal.Lines.Enqueue("DEVICE");
        terminal.Lines.Enqueue("");
        terminal.Lines.Enqueue("new-host");
        terminal.Lines.Enqueue("");
        terminal.Lines.Enqueue("");
        terminal.Lines.Enqueue("");
        terminal.Lines.Enqueue("");
        var count = 0;
        account.Me = () => Task.FromResult(new AuthInfo(owner, "Test", "test@example.invalid", ++count <= 2 ? "here" : "new"));
        engine.SetUp = () =>
        {
            remote.Add(new("fresh", "system", false, "new", "linux"));
            return Task.FromResult<RepositorySetup>(new RepositorySetup.Ready("fresh"));
        };
        await ExpectAsync(ExitCode.Done, "setup", "--accept-telemetry", "--device-name=device", "--import-key-file=-");
        Assert.Empty(terminal.Lines);
        Assert.Equal("new-host", ProfileState.Load(profile).Machine!.Host);
        Assert.Equal("fresh", ProfileState.Load(profile).Config!.RepositoryId);
        Assert.Contains("desktop", Error, StringComparison.Ordinal);
        Assert.Equal(2, Error.Split("BXKR-TQLM", StringSplitOptions.None).Length - 1);
        Assert.Empty(checks);
    }

    [Fact]
    public async Task AKeptRepositoryDoesNotPreventSigningBackInToTheSibling()
    {
        await ConfigureAsync("first", "second");
        await ExpectAsync(ExitCode.Done, "backup", "remove", "first", "--keep-remote");
        await ExpectAsync(ExitCode.Done, "logout");
        engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready("repo-second"));
        await ExpectAsync(ExitCode.Done, "login");
        Assert.Equal("second", ProfileState.Load(profile).Name);
        Assert.Equal(2, remote.Count);
        Assert.Equal(Token, Session);
    }

    [Fact]
    public async Task ANewLocalSiblingDuringConfirmationPreventsTheLastBackupReset()
    {
        await ConfigureAsync("data");
        var config = ProfileState.Load(profile).Config!;
        clock.Poll = () =>
        {
            remote.Clear();
            profile.Store("added").Save(config with { RepositoryId = "another" });
        };
        await ExpectAsync(ExitCode.Failed, "backup", "remove", "data");
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Equal("another", ProfileState.Load(profile).Select("added").Config.RepositoryId);
    }

    [Fact]
    public async Task AChangedConnectionAfterTheTicketCannotBeDeleted()
    {
        await ConfigureAsync("data");
        clock.Poll = () =>
        {
            remote.Clear();
            connection = "another";
        };
        await ExpectAsync(ExitCode.Failed, "backup", "remove", "data");
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Equal("data", ProfileState.Load(profile).Name);
    }

    [Fact]
    public async Task NeitherATicketNorARepositoryNameCanEchoASecret()
    {
        await ConfigureAsync("mail");
        account.TicketReply = () => Task.FromResult(new Uri("https://example.invalid/?code=" + Token));
        await ExpectAsync(ExitCode.Failed, "backup", "remove", "mail", "--json");
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        Assert.Empty(account.ConnectionDeletions);
        await ExpectAsync(ExitCode.Done, "backup", "remove", "mail", "--keep-remote");
        remote[0] = remote[0] with { Name = Token };
        await ExpectAsync(ExitCode.InputNeeded, "setup", "--json", "--import-key-file=-", "--yes");
        Assert.Null(Session);
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    [Fact]
    public async Task ADirectoryReservedForAnInterruptedAddCannotCostTheMachineItsKey()
    {
        await ConfigureAsync("mail");
        var directory = Path.Join(profile.StateDirectory, "adding", "pending");
        PrivateStorage.EnsureDirectory(directory);
        await ExpectAsync(ExitCode.InputNeeded, "backup", "remove", "mail", "--json");
        Assert.Empty(account.Tickets);
        Assert.Equal(EngineFixture.MasterKey, Key);
        await ExpectAsync(ExitCode.Done, "unlink", "--yes");
        Assert.False(Directory.Exists(directory));
        Assert.Null(Key);
    }

    [Fact]
    public async Task ARejectedOrTimedOutTicketNeverChangesTheLocalProfile()
    {
        await ConfigureAsync("mail");
        account.TicketReply = () => throw new BackupDeletionException(BackupDeletionError.TimedOut);
        await ExpectAsync(ExitCode.Failed, "backup", "remove", "mail", "--json");
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        Assert.Empty(account.ConnectionDeletions);
        Assert.Equal(EngineFixture.MasterKey, Key);
    }

    [Fact]
    public async Task ARemoteRenameFailureLeavesEveryDirectoryInPlace()
    {
        await ConfigureAsync("data", "mail");
        account.UpdateReply = _ => throw new HttpRequestException(Token);
        await ExpectAsync(ExitCode.Failed, "backup", "rename", "data", "new");
        Assert.Equal(["data", "mail"], ProfileState.Load(profile).Backups.Select(item => item.Name));
        Assert.Single(account.Updates);
    }

    [Fact]
    public async Task RecoveryFinishesAnInterruptedPublicationWithoutReimporting()
    {
        remote.Add(new("one", "mail", false, connection, "linux"));
        await ReconnectAsync();
        var pending = Path.Join(profile.StateDirectory, ".lifecycle-reconnecting");
        PrivateStorage.EnsureDirectory(pending);
        File.Move(profile.MachineFile, Path.Join(pending, Path.GetFileName(profile.MachineFile)));
        PrivateStorage.EnsureDirectory(profile.SetupDirectory);
        await ReconnectAsync();
        Assert.False(Directory.Exists(pending));
        Assert.False(Directory.Exists(profile.SetupDirectory));
        Assert.Equal("mail", ProfileState.Load(profile).Name);
        Assert.Single(engine.Imports);
    }

    [Fact]
    public async Task ReconnectOnlyRepeatsTheHiddenPromptForMalformedAndIncorrectKeys()
    {
        remote.Add(new("a", "mail", false, connection, "linux"));
        terminal.Interactive = true;
        terminal.Lines.Enqueue("maybe");
        terminal.Lines.Enqueue("");
        var wrong = RepositoryKeys.GenerateMasterKey();
        var attempts = new Queue<string>(["typo", wrong, EngineFixture.MasterKey]);
        terminal.Hidden = attempts.Dequeue;

        await ExpectAsync(ExitCode.Done, "setup", "--accept-telemetry", "--device-name=device");
        Assert.Empty(attempts);
        Assert.Empty(terminal.Lines);
        Assert.Equal(["a", "a"], checks);
        Assert.Equal(EngineFixture.MasterKey, Key);
        Assert.Single(engine.Imports);
        Assert.Contains(Text.ErrorInvalidRecoveryKey, Error, StringComparison.Ordinal);
        Assert.Contains(Text.ErrorKeyDoesNotOpenBackup, Error, StringComparison.Ordinal);
        Assert.DoesNotContain(wrong, Output + Error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task WrongImportedKeyNeverFallsBackToAnInteractivePrompt()
    {
        remote.Add(new("a", "mail", false, connection, "linux"));
        terminal.Interactive = true;
        terminal.Input = RepositoryKeys.GenerateMasterKey();
        await ExpectAsync(ExitCode.InputNeeded, "setup", "--accept-telemetry", "--device-name=device",
            "--reconnect-existing", "--import-key-file=-");
        Assert.Equal(["a"], checks);
        Assert.Empty(engine.Imports);
        Assert.Null(Key);
        Assert.DoesNotContain(Text.CliReconnectKey, Error, StringComparison.Ordinal);
        Assert.DoesNotContain(terminal.Input, Output + Error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task InteractiveRebuildReadsOneHiddenKeyAndPausesWhenTheFoldersAreUnavailable()
    {
        var longName = new string('a', 40);
        remote.Add(new("a", longName, false, connection, "linux"));
        remote.Add(new("b", longName, false, connection, "linux"));
        engine.SnapshotList = [];
        terminal.Interactive = true;
        terminal.Lines.Enqueue("");
        var prompts = 0;
        terminal.Hidden = () =>
        {
            prompts++;
            return EngineFixture.MasterKey;
        };
        await ExpectAsync(ExitCode.Done, "setup", "--accept-telemetry", "--device-name=device");
        Assert.Equal(1, prompts);
        Assert.Single(engine.Imports);
        var state = ProfileState.Load(profile);
        Assert.All(state.Backups, backup => Assert.True(backup.Config.SchedulePaused));
        Assert.True(BackupOptions.ValidName(state.Select(longName[..30] + "-2").Name));
        Assert.Contains("paused", Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RepositoryChangesDuringRebuildDoNotPublishAPartialSet()
    {
        remote.Add(new("a", "first", false, connection, "linux"));
        engine.KeyOpens = (_, _) =>
        {
            remote.Add(new("b", "second", false, connection, "linux"));
            return true;
        };
        await ReconnectAsync(ExitCode.Failed);
        Assert.Empty(ProfileState.Load(profile).Backups);
        Assert.False(File.Exists(profile.MachineFile));
        Assert.Empty(account.Updates);
    }

    [Fact]
    public async Task AKeyFileAliasAndItsTargetAreExcludedFromEveryReconnectedBackup()
    {
        remote.Add(new("a", "first", false, connection, "linux"));
        remote.Add(new("b", "second", false, connection, "linux"));
        var path = Path.Join(root.FullName, "key");
        var link = path + "-link";
        File.WriteAllText(path, EngineFixture.MasterKey);
        File.CreateSymbolicLink(link, path);
        await ExpectAsync(ExitCode.Done, "setup", "--accept-telemetry", "--reconnect-existing", "--import-key-file", link, "--json");
        Assert.All(ProfileState.Load(profile).Backups, backup =>
        {
            Assert.Contains(path, backup.Config.Excludes);
            Assert.Contains(link, backup.Config.Excludes);
        });
        using var document = JsonDocument.Parse(Output.Split('\n', StringSplitOptions.RemoveEmptyEntries)[^1]);
        Assert.Equal(2, document.RootElement.GetProperty("result").GetProperty("backups").GetArrayLength());
    }
}
