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
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class NamedBackupsTests : IAsyncLifetime
{
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("futo-multiple-");
    private readonly FakeEngine engine = new();
    private readonly List<RemoteRepository> repositories = [];
    private readonly List<RemoteRepository> renamed = [];
    private readonly HttpClient http = new(new FakeDiscoveryHandler(HttpStatusCode.OK));
    private readonly Profile profile;
    private readonly string folder;
    private readonly AppConfig initial;
    private bool renameFails;
    private string output = string.Empty;

    public NamedBackupsTests()
    {
        profile = new Profile(Path.Combine(root.FullName, "state"), Path.Combine(root.FullName, "cache"), Path.Combine(root.FullName, "run"));
        folder = root.CreateSubdirectory("folder").FullName;
        var now = DateTimeOffset.UtcNow;
        initial = AppConfig.Defaults("device", ServerDefaults.Home, profile.Desktop) with
        {
            AccountId = "user-1",
            TelemetryConsentedAt = now,
            RecoveryKeyConfirmedAt = now,
            OnboardingCompletedAt = now,
            RepositoryId = "first",
            Folders = [folder],
            Schedule = Schedule.Daily(3, 15),
            KeepAwake = false,
        };
    }

    public async ValueTask InitializeAsync()
    {
        PrivateStorage.EnsureDirectory(profile.StateDirectory);
        PrivateStorage.EnsureDirectory(profile.PrivateDirectory);
        PrivateStorage.EnsureDirectory(profile.BackupsDirectory);
        await MachineSettings.From(initial).SaveAsync(profile);
        var secrets = profile.OpenSecrets();
        secrets.Set(SecretKey.MasterKey, EngineFixture.MasterKey);
        secrets.Set(SecretKey.AccessToken, "test-session");
        Attach("system", "first");
        engine.RepositoriesOfThisType = () => Task.FromResult<IReadOnlyList<RemoteRepository>>(repositories);
        engine.KeyOpens = (_, key) => key == EngineFixture.MasterKey;
        engine.SetUp = () =>
        {
            if (engine.SetUps == 1)
            {
                return Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting(repositories, EngineFixture.MasterKey));
            }

            repositories.Add(new("created", "device", false, "connection-1", "linux"));
            return Task.FromResult<RepositorySetup>(new RepositorySetup.Ready("created"));
        };
    }

    public ValueTask DisposeAsync()
    {
        http.Dispose();
        root.Delete(recursive: true);
        return ValueTask.CompletedTask;
    }

    private void Attach(string name, string id)
    {
        PrivateStorage.EnsureDirectory(profile.BackupDirectory(name));
        profile.Store(name).Save(initial with { RepositoryId = id });
        repositories.Add(new(id, name, false, "connection-1", "linux"));
    }

    private InstanceServices Build(Profile paths, InstancePlatform platform, LinuxSecretStore secrets)
    {
        platform.InhibitSleep = () => new MemoryStream();
        engine.Secrets = secrets;
        var account = new FakeAccount(secrets)
        {
            Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>(repositories),
            UpdateReply = repo =>
            {
                renamed.Add(repo);
                return renameFails ? throw new HttpRequestException() : Task.FromResult(repo);
            },
        };
        return new(engine, account);
    }

    private Task ExpectAsync(int expected, params string[] args) =>
        ExpectWithTokenAsync(expected, TestContext.Current.CancellationToken, args);

    private async Task ExpectWithTokenAsync(int expected, CancellationToken cancellation, params string[] args)
    {
        using var terminal = new TerminalCapture();
        var diagnostics = new MachineDiagnostics(profile, (_, _, _) => throw new InvalidOperationException(),
            () => throw new InvalidOperationException(), new Discovery(http));
        var host = new AccountHost(profile, "device", false, new Random(7), TimeProvider.System, Build);
        var exit = await new CliApp(terminal, () => 0, "1.2.3", diagnostics, host).RunAsync([.. args, "--json"], cancellation);
        output = terminal.Output.ToString()!;
        Assert.True(exit == expected, $"Exit {exit}, expected {expected}. {output}");
    }

    private JsonElement Result()
    {
        using var document = JsonDocument.Parse(output.Split('\n', StringSplitOptions.RemoveEmptyEntries)[^1]);
        return document.RootElement.GetProperty("result").Clone();
    }

    [Fact]
    public async Task AddingARepositoryUsesTheSharedKeyAndLeavesTheFirstBackupAlone()
    {
        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--folder", folder, "--schedule", "daily@05:30", "--retention", "30d");
        Assert.Equal("created", Result().GetProperty("repositoryId").GetString());
        Assert.Equal("work", Assert.Single(renamed).Name);
        Assert.Equal(2, engine.SetUps);
        Assert.Empty(engine.Imports);
        var state = ProfileState.Load(profile);
        Assert.Equal(["system", "work"], state.Backups.Select(item => item.Name));
        Assert.Equal(initial.Schedule, state.Select("system").Config.Schedule);
        var config = state.Select("work").Config;
        Assert.Equal([folder], config.Folders);
        Assert.Equal(Schedule.Daily(5, 30), config.Schedule);
        Assert.Equal(RetentionPreset.Days30.Retention(), config.Retention);
        Assert.Equal(MachineSettings.From(initial), MachineSettings.From(config));
        Assert.NotNull(config.OnboardingCompletedAt);
        Assert.Empty(engine.BackedUp);
    }

    [Fact]
    public async Task NewBackupsKeepTheDailyScheduleAndStandardRetention()
    {
        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--folder", folder);

        var config = ProfileState.Load(profile).Select("work").Config;
        Assert.Equal(ScheduleKind.Daily, config.Schedule.Kind);
        Assert.Equal(SnapshotRetention.Standard, config.Retention);
        Assert.Empty(engine.BackedUp);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("daily@05:30", null)]
    [InlineData(null, "30d")]
    [InlineData("daily@05:30", "30d")]
    public async Task AdoptionRequiresExplicitSchedulingAndPruning(string? schedule, string? retention)
    {
        repositories.Add(new("old", "laptop", false, "remote", "linux"));
        var args = new List<string> { "backup", "add", "work", "--existing", "old", "--folder", folder };
        if (schedule is not null) args.AddRange(["--schedule", schedule]);
        if (retention is not null) args.AddRange(["--retention", retention]);

        await ExpectAsync(ExitCode.Done, [.. args]);

        var config = ProfileState.Load(profile).Select("work").Config;
        Assert.Equal(schedule is null ? Schedule.Manual : Schedule.Daily(5, 30), config.Schedule);
        Assert.Equal((retention is null ? RetentionPreset.Never : RetentionPreset.Days30).Retention(), config.Retention);
        Assert.Empty(engine.BackedUp);
    }

    [Fact]
    public async Task AdoptionWithRunNowRunsOnceWithoutEnablingSchedulingOrPruning()
    {
        repositories.Add(new("old", "laptop", false, "remote", "linux"));

        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--existing", "old", "--folder", folder, "--run-now");

        var run = Assert.Single(engine.BackedUp);
        Assert.Equal("old", run.RepositoryId);
        Assert.Equal(RetentionPreset.Never.Retention(), run.SnapshotRetention);
        var config = ProfileState.Load(profile).Select("work").Config;
        Assert.Equal(Schedule.Manual, config.Schedule);
        Assert.Equal(RetentionPreset.Never.Retention(), config.Retention);
    }

    [Fact]
    public async Task AddWithRunNowStartsOnlyTheNewBackupAfterItIsPublished()
    {
        engine.Backup = _ =>
        {
            Assert.Equal("created", ProfileState.Load(profile).Select("work").Config.RepositoryId);
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--folder", folder, "--run-now");
        Assert.Equal("created", Assert.Single(engine.BackedUp).RepositoryId);
        Assert.Null(ProfileState.Load(profile).Select("system").Config.LastRun);
    }

    [Fact]
    public async Task CorruptProfilesFailBeforeAnEngineClaim()
    {
        Attach("alpha", "first");
        await ExpectAsync(ExitCode.Storage, "run", "--all");
        profile.Store("alpha").Save(initial with { RepositoryId = "second", AccountId = "someone-else" });
        await ExpectAsync(ExitCode.Storage, "backups");
        profile.Store("alpha").Save(initial with { RepositoryId = "second", ServerUrl = new Uri("https://example.test/") });
        await ExpectAsync(ExitCode.Storage, "run", "-b", "system");
        Assert.Empty(engine.BackedUp);
        Assert.Equal(0, engine.KeyReads);
    }

    [Fact]
    public async Task MissingSnapshotFoldersRequireAnExplicitChoiceAndKeepTheOriginalBackupUsable()
    {
        repositories.Add(new("old", "laptop", false, "remote", "linux"));
        await ExpectAsync(ExitCode.InputNeeded, "backup", "add", "work", "--existing", "old");
        Assert.Empty(renamed);
        Assert.Single(ProfileState.Load(profile).Backups);
        await ExpectAsync(ExitCode.InputNeeded, "backup", "add", "work", "--folder", folder);
        Assert.Empty(renamed);
        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--existing", "old", "--folder", folder);
        Assert.Equal([folder], ProfileState.Load(profile).Select("work").Config.Folders);
        Assert.Equal("old", Assert.Single(renamed).Id);
    }

    [Fact]
    public async Task AFailedRenameCanBeRetriedWithoutCreatingAnotherRepository()
    {
        renameFails = true;
        await ExpectAsync(ExitCode.Failed, "backup", "add", "work", "--folder", folder);
        Assert.Single(ProfileState.Load(profile).Backups);
        Assert.Single(renamed);
        renameFails = false;
        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--folder", folder);
        Assert.Equal(2, engine.SetUps);
        Assert.Equal(["created", "created"], renamed.Select(repo => repo.Id));
        Assert.Equal(2, ProfileState.Load(profile).Backups.Count);
    }

    [Fact]
    public async Task AdoptionTakesExistingFoldersFromTheNewestSnapshot()
    {
        repositories.Add(new("old", "laptop", false, "remote", "linux"));
        engine.SnapshotList =
        [
            new("abcd", "abcd", DateTimeOffset.UtcNow, [folder, Path.Combine(folder, "gone")], "device", [], null, null, null),
            new("efgh", "efgh", DateTimeOffset.UtcNow.AddDays(-1), [root.FullName], "device", [], null, null, null),
        ];
        await ExpectAsync(ExitCode.Done, "backup", "add", "work", "--existing", "old");
        var config = ProfileState.Load(profile).Select("work").Config;
        Assert.Equal("old", config.RepositoryId);
        Assert.Equal([folder], config.Folders);
        Assert.Equal(0, engine.SetUps);
        Assert.Empty(engine.Imports);
    }

    [Fact]
    public async Task ARepositoryNeedingADifferentKeyDoesNotReplaceTheMachineKey()
    {
        repositories.Add(new("old", "laptop", false, "remote", "linux"));
        var checkedIds = new List<string>();
        engine.KeyOpens = (id, _) => { checkedIds.Add(id); return false; };
        await ExpectAsync(ExitCode.InputNeeded, "backup", "add", "work", "--existing", "old", "--folder", folder);
        Assert.NotEmpty(checkedIds);
        Assert.All(checkedIds, id => Assert.Equal("old", id));
        Assert.Empty(renamed);
        Assert.Empty(engine.Imports);
        Assert.Equal(EngineFixture.MasterKey, profile.OpenSecrets().Get(SecretKey.MasterKey));
        Assert.Single(ProfileState.Load(profile).Backups);
    }

    [Fact]
    public async Task NeitherAnAttachedIdNorAnExistingNameCanBeReused()
    {
        await ExpectAsync(ExitCode.InputNeeded, "backup", "add", "work", "--existing", "first");
        await ExpectAsync(ExitCode.Usage, "backup", "add", "system", "--folder", folder);
        await ExpectAsync(ExitCode.NotFound, "backup", "add", "work", "--existing", "missing");
        Assert.Empty(renamed);
        Assert.Equal(0, engine.SetUps);
    }

    [Fact]
    public async Task ListingUsesTheRepositorySizeAndCountsOnlyLoadedSnapshots()
    {
        var now = DateTimeOffset.UtcNow;
        profile.Store("system").Save(initial with
        {
            LastRun = new RunRecord { StartedAt = now.AddMinutes(-1), FinishedAt = now, Status = BackupStatus.Complete },
        });
        engine.SnapshotList = [new("abcd", "abcd", now, [folder], "device", [], null, null, null)];
        repositories[0] = repositories[0] with { SizeBytes = 31415 };
        await ExpectAsync(ExitCode.Done, "backups");
        var view = Assert.Single(Result().EnumerateArray());
        Assert.Equal(1, view.GetProperty("snapshotCount").GetInt32());
        Assert.Equal(31415, view.GetProperty("storedBytes").GetInt64());
        Assert.False(view.GetProperty("estimated").GetBoolean());
        Assert.Equal(now, view.GetProperty("lastRun").GetProperty("finishedAt").GetDateTimeOffset());

        await ExpectAsync(ExitCode.Done, "logout");
        await ExpectAsync(ExitCode.Done, "backup", "list");
        var offline = Assert.Single(Result().EnumerateArray());
        Assert.False(offline.TryGetProperty("snapshotCount", out _));
        Assert.False(offline.TryGetProperty("storedBytes", out _));
    }

    [Theory]
    [InlineData("backups")]
    [InlineData("backup list")]
    public async Task ListingKeepsPruneWarningsWithoutPrintingTheMessage(string command)
    {
        var now = DateTimeOffset.UtcNow;
        profile.Store("system").Save(initial with
        {
            LastRun = new RunRecord
            {
                StartedAt = now.AddMinutes(-1),
                FinishedAt = now,
                Status = BackupStatus.Complete,
                Message = "Pruning failed",
            },
        });

        await ExpectAsync(ExitCode.Done, command.Split(' '));
        var last = Assert.Single(Result().EnumerateArray()).GetProperty("lastRun");
        Assert.Equal("warn", last.GetProperty("status").GetString());
        Assert.DoesNotContain("Pruning failed", output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ListingIsStableAndIndividualChangesRequireAName()
    {
        Attach("alpha", "second");
        await ExpectAsync(ExitCode.Done, "backup", "list");
        var list = output;
        Assert.Equal(["alpha", "system"], Result().EnumerateArray().Select(item => item.GetProperty("name").GetString()));
        await ExpectAsync(ExitCode.Done, "backups");
        Assert.Equal(list, output);
        await ExpectAsync(ExitCode.Usage, "pause");
        await ExpectAsync(ExitCode.NotFound, "pause", "--backup", "missing");
        await ExpectAsync(ExitCode.Done, "pause", "-b", "alpha");
        var state = ProfileState.Load(profile);
        Assert.True(state.Select("alpha").Config.SchedulePaused);
        Assert.False(state.Select("system").Config.SchedulePaused);
    }

    [Fact]
    public async Task AMachineChangeReachesEveryConfigButDoesNotCopyIndividualSchedules()
    {
        Attach("alpha", "second");
        await ExpectAsync(ExitCode.Done, "schedule", "daily@22:15", "-b", "alpha");
        await ExpectAsync(ExitCode.Done, "settings", "upload-connections", "4");
        Assert.Equal(4, MachineSettings.Load(profile).UploadConnections);
        var alpha = profile.Store("alpha").Load("device", ServerDefaults.Home, profile.Desktop);
        var system = profile.Store("system").Load("device", ServerDefaults.Home, profile.Desktop);
        Assert.Equal(4, alpha.UploadConnections);
        Assert.Equal(4, system.UploadConnections);
        Assert.Equal(Schedule.Daily(22, 15), alpha.Schedule);
        Assert.Equal(initial.Schedule, system.Schedule);
    }

    [Theory]
    [InlineData(BackupStatus.Complete, ExitCode.Done, 2)]
    [InlineData(BackupStatus.Warn, ExitCode.Warnings, 2)]
    [InlineData(BackupStatus.Failed, ExitCode.Failed, 2)]
    [InlineData(BackupStatus.Cancelled, ExitCode.Cancelled, 1)]
    public async Task RunAllReportsEachOutcomeAndContinuesUnlessCancelled(BackupStatus first, int expected, int count)
    {
        Attach("alpha", "second");
        engine.Backup = _ => Task.FromResult(new RunRecord
        {
            Status = engine.BackedUp.Count == 1 ? first : BackupStatus.Complete,
            StartedAt = DateTimeOffset.UtcNow,
            FinishedAt = DateTimeOffset.UtcNow,
        });
        await ExpectAsync(expected, "run", "--all");
        Assert.Equal(count, engine.BackedUp.Count);
        Assert.Equal("second", engine.BackedUp[0].RepositoryId);
        Assert.Equal(count, Result().GetArrayLength());
        Assert.Equal("alpha", Result()[0].GetProperty("backup").GetString());
        if (count == 2) Assert.Equal("system", Result()[1].GetProperty("backup").GetString());
        Assert.Equal(first, ProfileState.Load(profile).Select("alpha").Config.LastRun!.Status);
    }

    [Fact]
    public async Task CancellingBeforeTheNextRunPreservesTheCompletedBatchResults()
    {
        Attach("alpha", "second");
        using var stop = new CancellationTokenSource();
        engine.Backup = _ =>
        {
            stop.Cancel();
            return Task.FromResult(new RunRecord
            {
                Status = BackupStatus.Complete,
                StartedAt = DateTimeOffset.UtcNow,
                FinishedAt = DateTimeOffset.UtcNow,
            });
        };

        await ExpectWithTokenAsync(ExitCode.Cancelled, stop.Token, "run", "--all");
        Assert.Single(engine.BackedUp);
        Assert.Equal(1, Result().GetArrayLength());
        Assert.Equal("alpha", Result()[0].GetProperty("backup").GetString());
        Assert.Equal("complete", Result()[0].GetProperty("run").GetProperty("status").GetString());
    }

    [Theory]
    [InlineData("login")]
    [InlineData("logout")]
    public async Task ChangingSignInOpensOnlyTheFirstBackup(string command)
    {
        Attach("work", "second");
        if (command == "login") profile.OpenSecrets().Delete(SecretKey.AccessToken);
        var listed = new List<string?>();
        engine.ListingSnapshots = config => listed.Add(config.RepositoryId);

        await ExpectAsync(ExitCode.Done, command);

        if (command == "login") Assert.Empty(listed);
        else Assert.Equal(["first"], listed);
        Assert.Equal(1, engine.KeyReads);
    }

    [Fact]
    public async Task SigningOutAndBackInKeepsBothRepositoriesAttached()
    {
        Attach("alpha", "second");
        await ExpectAsync(ExitCode.Done, "logout");
        Assert.Null(profile.OpenSecrets().Get(SecretKey.AccessToken));
        await ExpectAsync(ExitCode.Done, "login");
        Assert.Equal("token", profile.OpenSecrets().Get(SecretKey.AccessToken));
        Assert.Equal(2, ProfileState.Load(profile).Backups.Count);
        Assert.Empty(engine.Imports);
    }

    [Theory]
    [InlineData("backup add work")]
    [InlineData("backup add ../work --folder /")]
    [InlineData("backup add work --folder / --import-key-file /key")]
    [InlineData("backup list --existing id")]
    [InlineData("backups --folder /")]
    [InlineData("backup add work --existing id -b system")]
    [InlineData("run -b system --all")]
    [InlineData("run --run-now")]
    [InlineData("restore latest --all --target /tmp")]
    public void OptionsAreScopedToTheirVerb(string arguments) =>
        Assert.NotNull(CommandLine.Parse(arguments.Split(' ')).Error);
}
