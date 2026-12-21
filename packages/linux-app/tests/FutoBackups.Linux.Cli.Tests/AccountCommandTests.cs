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
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class AccountCommandTests : IDisposable
{
    private const string Token = "private-access-token";
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("futo-setup-");
    private readonly Profile profile;
    private readonly List<RemoteRepository> remote = [];
    private readonly List<string> created = [];
    private readonly List<string> renamed = [];
    private readonly TerminalCapture terminal = new();
    private readonly HttpClient http = new(new FakeDiscoveryHandler(HttpStatusCode.OK));
    private readonly CancellationTokenSource cancellation = new();
    private string owner = "user-1";
    private bool failRename;
    private bool failListing;
    private bool failInit;
    private bool failEngineListing;
    private bool cancelPolling;
    private bool pollingCancelled;
    private bool allowServer;
    private int starts;

    public AccountCommandTests()
    {
        profile = new Profile(Path.Combine(root.FullName, "state"), Path.Combine(root.FullName, "cache"), Path.Combine(root.FullName, "run"));
    }

    private string KeyFile => Path.Combine(root.FullName, "saved-key");
    private string Output => terminal.Output.ToString()!;
    private string Error => terminal.Error.ToString()!;
    private string? StoredKey => profile.OpenSecrets().Get(SecretKey.MasterKey);
    private string? StoredToken => profile.OpenSecrets().Get(SecretKey.AccessToken);

    public void Dispose()
    {
        terminal.Dispose();
        cancellation.Dispose();
        http.Dispose();
        root.Delete(recursive: true);
    }

    private InstanceServices Build(Profile paths, InstancePlatform platform, LinuxSecretStore secrets)
    {
        starts++;
        var account = new FakeAccount(secrets)
        {
            IssuedToken = Token,
            Me = () => Task.FromResult(new AuthInfo(owner, "Name", "mail@example.test", "here")),
            Repositories = () => failListing ? throw new HttpRequestException(Token)
                : Task.FromResult<IReadOnlyList<RemoteRepository>>(remote),
            UpdateReply = repository =>
            {
                renamed.Add(repository.Name);
                return failRename ? throw new HttpRequestException(Token) : Task.FromResult(repository);
            },
        };
        var fixture = new EngineFixture(paths.TemporaryDirectory, platform.Desktop, environment => environment with
        {
            Secrets = secrets,
            CacheDirectory = Path.Combine(paths.CacheDirectory, "restic"),
            AlwaysExcluded = platform.MandatoryExcludedPaths,
        });
        fixture.Api.Listing = _ => failEngineListing ? throw new HttpRequestException(Token)
            : Task.FromResult<IReadOnlyList<RemoteRepository>>(remote);
        fixture.Restic.Handler = async (invocation, _, token) =>
        {
            await Task.Yield();
            token.ThrowIfCancellationRequested();
            if (invocation.Arguments[0] == "init")
            {
                created.AddRange(fixture.Api.Calls);
                remote.Add(new RemoteRepository("repo-1", "device", false, "here", "linux", 1));
                if (failInit) throw new HttpRequestException(Token);
            }

            return new ResticResult(0, "[]", string.Empty);
        };
        return new(fixture.Engine, cancelPolling ? new CancellingAccount(account, cancellation, () => pollingCancelled = true) : account);
    }

    private Task<int> RunAsync(params string[] args)
    {
        var diagnostics = new MachineDiagnostics(profile, (_, _, _) => throw new InvalidOperationException(),
            () => throw new InvalidOperationException(), new Discovery(http));
        var host = new AccountHost(profile, "device", allowServer, new Random(7), TimeProvider.System, Build);
        return new CliApp(terminal, () => 0, "1.2.3", diagnostics, host).RunAsync(args, cancellation.Token);
    }

    private Task<int> GenerateAsync() => RunAsync("setup", "--accept-telemetry", "--save-key-to", KeyFile, "--json");

    [Fact]
    public async Task GeneratedKeyIsPrivateAndTheRealModelCreatesOneNamedBackup()
    {
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        Assert.Equal(["create device"], created);
        Assert.Equal(["system"], renamed);
        var state = ProfileState.Load(profile);
        var config = Assert.IsType<AppConfig>(state.Config);
        Assert.Equal(MachineSettings.From(config), state.Machine);
        Assert.Equal("user-1", config.AccountId);
        Assert.NotNull(config.TelemetryConsentedAt);
        Assert.NotNull(config.RecoveryKeyConfirmedAt);
        Assert.NotNull(config.OnboardingCompletedAt);
        Assert.Equal("repo-1", config.RepositoryId);
        Assert.Equal(["/"], config.Folders);
        Assert.Equal(SnapshotRetention.Standard, config.SnapshotRetention);
        Assert.Equal(ScheduleKind.Daily, config.Schedule.Kind);
        Assert.InRange(config.Schedule.Hour, 1, 4);
        Assert.Equal(0, config.Schedule.Minute % 5);
        Assert.Equal(1, config.ExcludeDefaultsVersion);
        Assert.Contains(KeyFile, config.Excludes);
        Assert.Equal(Token, StoredToken);
        var key = File.ReadAllText(KeyFile).Trim();
        Assert.True(RepositoryKeys.IsValidMasterKey(key));
        Assert.Equal(key, StoredKey);
        foreach (var file in new[] { KeyFile, profile.SecretsFile, profile.MachineFile, profile.Store("system").FilePath, Path.Combine(profile.StateDirectory, InstanceLock.FileName) })
        {
            Assert.Equal(CliConstants.PrivateFileMode, File.GetUnixFileMode(file));
        }

        Assert.All(root.EnumerateDirectories("*", SearchOption.AllDirectories),
            directory => Assert.Equal(CliConstants.PrivateDirectoryMode, directory.UnixFileMode));
        Assert.True(Directory.Exists(profile.TemporaryDirectory));
        var lines = Output.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(2, lines.Length);
        using var login = JsonDocument.Parse(lines[0]);
        Assert.Equal("login", login.RootElement.GetProperty("event").GetString());
        Assert.Equal("BXKR-TQLM", login.RootElement.GetProperty("code").GetString());
        using var result = JsonDocument.Parse(lines[1]);
        Assert.True(result.RootElement.GetProperty("result").GetProperty("setUp").GetBoolean());
        Assert.Contains("https://futo.cloud/device", Error, StringComparison.Ordinal);
        Assert.Contains("BXKR-TQLM", Error, StringComparison.Ordinal);
        var visible = Output + Error + File.ReadAllText(profile.MachineFile) + File.ReadAllText(profile.Store("system").FilePath);
        Assert.DoesNotContain(key, visible, StringComparison.OrdinalIgnoreCase);
        Assert.All(RepositoryKeys.DisplayLines(key), line => Assert.DoesNotContain(line, visible, StringComparison.OrdinalIgnoreCase));
        Assert.DoesNotContain(Token, visible, StringComparison.Ordinal);
    }

    [Fact]
    public async Task InteractiveConfirmationRetriesHiddenAndOtherConnectionsAreNeverAdopted()
    {
        remote.Add(new("elsewhere", "desktop", false, "other", "linux"));
        terminal.Interactive = true;
        foreach (var line in new[] { "y", "server", "n", "night", "", "weekly@sun@01:25", "30d" }) terminal.Lines.Enqueue(line);
        var attempts = 0;
        terminal.Hidden = () => ++attempts == 1 ? "wrong" : StoredKey;

        Assert.Equal(ExitCode.Done, await RunAsync("setup"));
        Assert.Equal(2, attempts);
        Assert.Empty(terminal.Lines);
        Assert.Contains("Telemetry", Error, StringComparison.Ordinal);
        Assert.Contains("don't match", Error, StringComparison.Ordinal);
        Assert.Contains(RepositoryKeys.DisplayLines(StoredKey!)[0], Error, StringComparison.Ordinal);
        Assert.DoesNotContain(StoredKey!, Output, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(["create server"], created);
        Assert.Equal(["night"], renamed);
        var config = ProfileState.Load(profile).Config!;
        Assert.Equal(Schedule.Weekly(DayOfWeek.Sunday, 1, 25), config.Schedule);
        Assert.Equal(RetentionPreset.Days30.Retention(), config.Retention);
        Assert.Equal("repo-1", config.RepositoryId);
    }

    [Fact]
    public async Task StdinImportAndRepeatedOptionsAreAppliedWithoutPrompts()
    {
        var a = root.CreateSubdirectory("a").FullName;
        var b = root.CreateSubdirectory("b").FullName;
        terminal.Interactive = true;
        terminal.Input = string.Join('\n', RepositoryKeys.DisplayLines(EngineFixture.MasterKey));
        Assert.Equal(ExitCode.Done, await RunAsync("--json", "setup", "--name=web", "--import-key-file", "-", "--accept-telemetry",
            "--folder", a, "--folder=" + b, "--no-default-excludes", "--exclude", "foo", "--exclude=bar",
            "--schedule", "cron@0 1 * * *", "--retention=latest-two"));
        var config = ProfileState.Load(profile).Config!;
        Assert.Equal(EngineFixture.MasterKey, StoredKey);
        Assert.Equal([a, b], config.Folders);
        Assert.Equal(["foo", "bar"], config.Excludes);
        Assert.Equal(Schedule.Custom("0 1 * * *"), config.Schedule);
        Assert.Equal(RetentionPreset.LatestTwo.Retention(), config.Retention);
        Assert.DoesNotContain(EngineFixture.MasterKey, Output + Error, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(["web"], renamed);
    }

    [Fact]
    public async Task DeclineAndMissingInputsNeverStartSignIn()
    {
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--yes", "--non-interactive"));
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--accept-telemetry", "--json"));
        terminal.Interactive = true;
        terminal.Lines.Enqueue("");
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--yes"));
        Assert.Equal(0, starts);
        Assert.False(File.Exists(profile.MachineFile));
        Assert.False(File.Exists(profile.SecretsFile));
    }

    [Fact]
    public async Task CompletedSetupIsOfflineAndIgnoresChangedFlags()
    {
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        var original = File.ReadAllText(profile.Store("system").FilePath);
        var initial = starts;
        failListing = true;
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--name", "changed", "--retention=never", "--save-key-to", KeyFile));
        Assert.Equal(initial, starts);
        Assert.Equal(original, File.ReadAllText(profile.Store("system").FilePath));
        Assert.Contains("--retention", Error, StringComparison.Ordinal);
        Assert.Contains("--name", Error, StringComparison.Ordinal);
        Assert.Single(created);
    }

    [Fact]
    public async Task ExistingDestinationIsNeverOverwritten()
    {
        File.WriteAllText(KeyFile, "original");
        Assert.Equal(ExitCode.Storage, await GenerateAsync());
        Assert.Equal("original", File.ReadAllText(KeyFile));
        Assert.Null(StoredKey);
        Assert.Equal(0, starts);
    }

    [Fact]
    public async Task OccupiedConnectionDropsTheSessionBeforeKeyCreation()
    {
        remote.Add(new("old", "other", false, "here", "linux"));
        Assert.Equal(ExitCode.InputNeeded, await GenerateAsync());
        Assert.Contains("--device-name", Output, StringComparison.Ordinal);
        Assert.Null(StoredToken);
        Assert.Null(StoredKey);
        Assert.Empty(created);
        Assert.False(File.Exists(KeyFile));
        remote.Clear();
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--device-name", "fresh", "--save-key-to", KeyFile));
        Assert.Equal(["create fresh"], created);
    }

    [Fact]
    public async Task ListingFailuresAndMalformedKeysAreRedacted()
    {
        failListing = true;
        Assert.Equal(ExitCode.Failed, await GenerateAsync());
        failListing = false;
        terminal.Input = Token;
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--json", "--import-key-file=-"));
        Assert.DoesNotContain(Token, Output + Error, StringComparison.Ordinal);
        Assert.Null(StoredKey);
        Assert.Empty(created);
    }

    [Fact]
    public async Task InterruptedConfirmationPreservesTheKeyAndRefusesReplacement()
    {
        terminal.Interactive = true;
        terminal.Lines.Enqueue("yes");
        terminal.Lines.Enqueue("");
        terminal.Lines.Enqueue("n");
        terminal.Hidden = () => null;
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup"));
        var original = StoredKey;
        Assert.NotNull(original);
        Assert.False(File.Exists(profile.MachineFile));
        terminal.Input = EngineFixture.MasterKey;
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--json", "--import-key-file=-"));
        Assert.Equal(original, StoredKey);
        Assert.Empty(created);
        File.WriteAllText(KeyFile, original);
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--json", "--import-key-file", KeyFile));
        Assert.Equal(original, StoredKey);
    }

    [Fact]
    public async Task RenameFailureCanResumeWithoutCreatingAnotherRepositoryOrKey()
    {
        failRename = true;
        Assert.Equal(ExitCode.Failed, await GenerateAsync());
        var original = StoredKey;
        Assert.False(File.Exists(profile.MachineFile));
        Assert.Equal("repo-1", ProfileState.Load(profile).Config!.RepositoryId);
        failRename = false;
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        Assert.Equal(original, StoredKey);
        Assert.Single(created);
        Assert.Equal(["system", "system"], renamed);
        Assert.DoesNotContain(Token, Output + Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task RetryPreservesTheKeyAndExcludesBothExportPaths()
    {
        failEngineListing = true;
        Assert.Equal(ExitCode.Failed, await GenerateAsync());
        var original = StoredKey;
        Assert.NotNull(original);
        Assert.Empty(created);
        failEngineListing = false;
        var second = KeyFile + ".second";
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--save-key-to", second));
        Assert.Equal(original, StoredKey);
        Assert.Equal(File.ReadAllText(KeyFile), File.ReadAllText(second));
        var config = ProfileState.Load(profile).Config!;
        Assert.Contains(KeyFile, config.Excludes);
        Assert.Contains(second, config.Excludes);
        Assert.Single(created);
    }

    [Fact]
    public async Task AmbiguousCreationIsNeverAdoptedOrRepeatedOnStartup()
    {
        failInit = true;
        Assert.Equal(ExitCode.Failed, await GenerateAsync());
        var original = StoredKey;
        failInit = false;
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--import-key-file", KeyFile));
        Assert.Single(created);
        Assert.Null(ProfileState.Load(profile).Config!.RepositoryId);
        Assert.False(File.Exists(profile.MachineFile));
        Assert.Equal(original, StoredKey);
    }

    [Fact]
    public async Task LoginBeforeSetupAndLogoutKeepIdentityAndNeverRunASchedule()
    {
        Assert.Equal(ExitCode.Done, await RunAsync("login", "--device-name=first"));
        Assert.False(File.Exists(profile.MachineFile));
        Assert.Equal(Token, StoredToken);
        Assert.Null(StoredKey);
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        Assert.Equal(["create first"], created);
        var key = StoredKey;
        Assert.Equal(ExitCode.Done, await RunAsync("logout"));
        Assert.Null(StoredToken);
        Assert.Equal(key, StoredKey);
        owner = "different";
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("login"));
        Assert.Null(StoredToken);
        owner = "user-1";
        Assert.Equal(ExitCode.Done, await RunAsync("login"));
        Assert.Equal(Token, StoredToken);
        Assert.Equal(key, StoredKey);
        Assert.Null(ProfileState.Load(profile).Config!.LastRun);
        Assert.Single(created);
    }

    [Fact]
    public async Task BusyProfileIsNeverOpenedAndCancelledCommandsStop()
    {
        using var held = InstanceLock.TryAcquire(profile.StateDirectory);
        Assert.NotNull(held);
        Assert.Equal(ExitCode.Busy, await RunAsync("login", "--wait=0"));
        cancellation.Cancel();
        Assert.Equal(ExitCode.Cancelled, await RunAsync("login"));
        Assert.Equal(0, starts);
    }

    [Fact]
    public async Task RefusesNewerMachineFilesSymlinksAndExtraBackups()
    {
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        var settings = MachineSettings.Load(profile);
        await (settings with { Version = 2 }).SaveAsync(profile);
        Assert.Equal(ExitCode.Storage, await RunAsync("login"));
        await settings.SaveAsync(profile);
        Directory.CreateDirectory(profile.BackupDirectory("second"));
        Assert.Equal(ExitCode.Storage, await RunAsync("setup"));
        Directory.Delete(profile.BackupDirectory("second"));
        File.Move(profile.SecretsFile, profile.SecretsFile + ".old");
        File.CreateSymbolicLink(profile.SecretsFile, profile.SecretsFile + ".old");
        Assert.Equal(ExitCode.Storage, await RunAsync("logout"));
        Assert.Single(created);
    }

    [Fact]
    public async Task ServerSelectionRequiresOptInAndNeverLeaksUrlCredentials()
    {
        Assert.Equal(ExitCode.Usage, await RunAsync("login", "--server=https://example.test/meta"));
        allowServer = true;
        Assert.Equal(ExitCode.Usage, await RunAsync("login", "--json", "--server=https://name:" + Token + "@example.test/meta"));
        Assert.DoesNotContain(Token, Output + Error, StringComparison.Ordinal);
        Assert.Equal(ExitCode.Done, await RunAsync("login", "--server=https://example.test/meta"));
        Assert.Equal("example.test", ProfileState.Load(profile).Config!.ServerUrl.Host);
        allowServer = false;
        Assert.Equal(ExitCode.Usage, await RunAsync("login"));
        Assert.Equal(Token, StoredToken);
        Assert.Equal(ExitCode.Done, await RunAsync("logout"));
        Assert.Null(StoredToken);
        Assert.Equal("example.test", ProfileState.Load(profile).Config!.ServerUrl.Host);
    }

    [Fact]
    public async Task SetupComparesTheSameNormalizedExclusionsItSaved()
    {
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--accept-telemetry", "--save-key-to", KeyFile, "--exclude", "/srv/cache/"));
        Assert.Contains("/srv/cache", ProfileState.Load(profile).Config!.Excludes);
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--exclude", "/srv/cache/"));
        Assert.DoesNotContain("--exclude", Error, StringComparison.Ordinal);
        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--exclude", "/srv/different"));
        Assert.Contains("--exclude", Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task CancellingTheDeviceFlowCancelsPollingAndReleasesTheLock()
    {
        cancelPolling = true;
        Assert.Equal(ExitCode.Cancelled, await RunAsync("login", "--json"));
        Assert.Contains("BXKR-TQLM", Output, StringComparison.Ordinal);
        Assert.True(pollingCancelled);
        Assert.DoesNotContain("polling-secret", Output + Error, StringComparison.Ordinal);
        Assert.Null(StoredToken);
        Assert.False(File.Exists(profile.MachineFile));
        using var acquired = await ProfileLock.AcquireAsync(profile, "0.25", TimeProvider.System, () => { }, TestContext.Current.CancellationToken);
        Assert.NotNull(acquired);
    }

    [Fact]
    public async Task InvalidSetupAnswersRepeatOnlyTheAffectedQuestion()
    {
        terminal.Interactive = true;
        foreach (var answer in new[]
        {
            "y", new string('x', 256), "my-server", "yes", "bad name", "-night", "night",
            "relative", root.FullName, "daily@25:00", "hourly", "forever", "30d",
        }) terminal.Lines.Enqueue(answer);
        var reads = 0;
        terminal.Hidden = () => ++reads == 1 ? EngineFixture.MasterKey : null;

        Assert.Equal(ExitCode.Done, await RunAsync("setup"));
        Assert.Empty(terminal.Lines);
        Assert.Equal(1, reads);
        Assert.Equal(["create my-server"], created);
        Assert.Equal(["night"], renamed);
        var config = ProfileState.Load(profile).Config!;
        Assert.Equal([root.FullName], config.Folders);
        Assert.Equal(Schedule.Hourly, config.Schedule);
        Assert.Equal(RetentionPreset.Days30.Retention(), config.Retention);
        Assert.Contains(Text.CliInvalidDevice, Error, StringComparison.Ordinal);
        Assert.Contains(Text.CliInvalidName, Error, StringComparison.Ordinal);
        Assert.Contains(Text.CliInvalidFolder, Error, StringComparison.Ordinal);
        Assert.Contains(Text.CliInvalidSchedule, Error, StringComparison.Ordinal);
        Assert.Contains(Text.CliInvalidRetention, Error, StringComparison.Ordinal);
        Assert.DoesNotContain(EngineFixture.MasterKey, Output + Error, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task AFolderCoveredByAnExclusionCanBeCorrectedWithoutEnteringTheNameAgain()
    {
        var excluded = root.CreateSubdirectory("excluded").FullName;
        var included = root.CreateSubdirectory("included").FullName;
        terminal.Interactive = true;
        terminal.Input = EngineFixture.MasterKey;
        foreach (var answer in new[] { "night", excluded, included, "", "" }) terminal.Lines.Enqueue(answer);

        Assert.Equal(ExitCode.Done, await RunAsync("setup", "--accept-telemetry", "--device-name=server",
            "--import-key-file=-", "--exclude", excluded));
        Assert.Empty(terminal.Lines);
        Assert.Equal(["night"], renamed);
        Assert.Equal([included], ProfileState.Load(profile).Config!.Folders);
        Assert.Contains(Text.CliInvalidExclude, Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task YesNoTyposDoNotDeclineConsentOrGenerateANewKey()
    {
        terminal.Interactive = true;
        foreach (var answer in new[] { "ye", " YES ", "", "yse", "Y", "", "", "", "" }) terminal.Lines.Enqueue(answer);
        var attempts = new Queue<string>([EngineFixture.MasterKey]);
        terminal.Hidden = attempts.Dequeue;

        Assert.Equal(ExitCode.Done, await RunAsync("setup"));
        Assert.Empty(terminal.Lines);
        Assert.Equal(EngineFixture.MasterKey, StoredKey);
        Assert.DoesNotContain(Text.CliStoreKeySafely, Error, StringComparison.Ordinal);
        Assert.Equal(2, Error.Split(Text.CliAgreeTelemetry, StringSplitOptions.None).Length - 1);
        Assert.Equal(2, Error.Split(Text.CliHasKey, StringSplitOptions.None).Length - 1);
    }

    [Fact]
    public async Task EndOfInputWhileCorrectingAnAnswerStopsBeforeCreatingABackup()
    {
        terminal.Interactive = true;
        terminal.Lines.Enqueue("bad name");
        terminal.Lines.Enqueue(null);
        terminal.Input = EngineFixture.MasterKey;
        Assert.Equal(ExitCode.InputNeeded, await RunAsync("setup", "--accept-telemetry", "--device-name=server", "--import-key-file=-"));
        Assert.Contains(Text.CliInvalidName, Error, StringComparison.Ordinal);
        Assert.Contains(Text.CliInputEnded, Error, StringComparison.Ordinal);
        Assert.Empty(created);
        Assert.False(File.Exists(profile.MachineFile));
    }

    [Theory]
    [InlineData("--name=bad name")]
    [InlineData("--folder=relative")]
    [InlineData("--schedule=bad")]
    [InlineData("--retention=bad")]
    public async Task InvalidFlagsNeverFallBackToPrompts(string option)
    {
        terminal.Interactive = true;
        Assert.Equal(ExitCode.Usage, await RunAsync("setup", option));
        Assert.Equal(0, starts);
        Assert.DoesNotContain(Text.CliAgreeTelemetry, Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task InteractiveImportDoesNotDisplayTheKey()
    {
        terminal.Interactive = true;
        foreach (var answer in new[] { "yes", "", "yes", "", "", "", "" }) terminal.Lines.Enqueue(answer);
        terminal.Hidden = () => EngineFixture.MasterKey;
        Assert.Equal(ExitCode.Done, await RunAsync("setup"));
        Assert.Equal(EngineFixture.MasterKey, StoredKey);
        Assert.DoesNotContain(EngineFixture.MasterKey, Output + Error, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(RepositoryKeys.DisplayLines(EngineFixture.MasterKey)[0], Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task StoredKeyMissingFromACompletedBackupIsNeverRegenerated()
    {
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        profile.OpenSecrets().Delete(SecretKey.MasterKey);
        Assert.Equal(ExitCode.NotSetUp, await RunAsync("setup", "--save-key-to", KeyFile + ".new"));
        Assert.Equal(ExitCode.NotSetUp, await RunAsync("login"));
        Assert.False(File.Exists(KeyFile + ".new"));
        Assert.Null(StoredKey);
        Assert.Single(created);
    }

    [Fact]
    public async Task PendingRotationAndCorruptFilesFailClosed()
    {
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        var secrets = profile.OpenSecrets();
        var key = StoredKey;
        secrets.Set(SecretKey.PendingKeyRotation, Token);
        Assert.Equal(ExitCode.Storage, await RunAsync("login"));
        Assert.Equal(key, StoredKey);
        secrets.Delete(SecretKey.PendingKeyRotation);
        File.WriteAllText(profile.Store("system").FilePath, Token);
        Assert.Equal(ExitCode.Storage, await RunAsync("setup", "--json"));
        Assert.Equal(Token, File.ReadAllText(profile.Store("system").FilePath));
        Assert.DoesNotContain(Token, Output + Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task PendingDirectoriesCannotBeUsedForKeyExportsThroughAnAlias()
    {
        Directory.CreateDirectory(profile.StateDirectory);
        var alias = Path.Combine(root.FullName, "alias");
        Directory.CreateSymbolicLink(alias, profile.StateDirectory);
        Assert.Equal(ExitCode.Usage, await RunAsync("setup", "--accept-telemetry", "--save-key-to", Path.Combine(alias, "machine.json")));
        Assert.False(File.Exists(profile.MachineFile));
        Assert.Equal(0, starts);
    }

    [Fact]
    public async Task StoredSignInSweepsOnlyTheIsolatedEngineDirectory()
    {
        Assert.Equal(ExitCode.Done, await GenerateAsync());
        var unrelated = root.CreateSubdirectory("futo-backups-key-elsewhere").FullName;
        var stale = Directory.CreateDirectory(Path.Combine(profile.TemporaryDirectory, "futo-backups-key-abandoned")).FullName;
        Assert.Equal(ExitCode.Done, await RunAsync("login"));
        Assert.True(Directory.Exists(unrelated));
        Assert.False(Directory.Exists(stale));
        Assert.Single(created);
    }

    private sealed class CancellingAccount(FakeAccount account, CancellationTokenSource source, Action observed) : IAccountService
    {
        public ISecretStore Secrets => account.Secrets;

        public Task<ServerInfo> ResolveAsync(Uri server, CancellationToken cancellation = default) => account.ResolveAsync(server, cancellation);

        public Task<DeviceAuthorization> StartDeviceAuthorizationAsync(Uri server, CancellationToken cancellation = default) =>
            Task.FromResult(new DeviceAuthorization("polling-secret", "BXKR-TQLM", "https://example.test/", "https://example.test/start", 900, 5));

        public async Task<string> WaitForTokenAsync(Uri server, DeviceAuthorization authorization, string connectionName, CancellationToken cancellation = default)
        {
            using var registration = cancellation.Register(observed);
            source.Cancel();
            await Task.Delay(TimeSpan.FromSeconds(3), cancellation);
            return Token;
        }

        public Task<IAccountApi> ClientAsync(Uri server, string? token, CancellationToken cancellation = default) =>
            account.ClientAsync(server, token, cancellation);

        public Task OpenBrowserAsync(Uri url) => throw new InvalidOperationException();
    }
}
