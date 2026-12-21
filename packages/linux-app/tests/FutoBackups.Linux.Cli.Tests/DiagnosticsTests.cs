using System.Net;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.State;
using FutoBackups.Core.Tests;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Tests;
using FutoBackups.YuccaApi;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class DiagnosticsTests : IAsyncLifetime
{
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("futo-cli-tests-");
    private readonly List<RemoteRepository> repositories = [];
    private PrivateBus? bus;
    private DBusConnection? client;
    private DBusConnection? server;
    private Profile profile = null!;
    private ProcessResult? service = new(0, "active\n");
    private ProcessResult? clock = new(0, "yes\n");
    private HttpStatusCode httpStatus = HttpStatusCode.OK;
    private string discoveryDocument = """{"api_root":"https://api.example.test"}""";

    public async ValueTask InitializeAsync()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        profile = new Profile(Path.Combine(root.FullName, "state"), Path.Combine(root.FullName, "cache"), Path.Combine(root.FullName, "run"));
        bus = await PrivateBus.StartAsync();
        client = await bus.ConnectAsync();
    }

    public async ValueTask DisposeAsync()
    {
        server?.Dispose();
        client?.Dispose();
        if (bus is not null) await bus.DisposeAsync();
        root.Delete(recursive: true);
    }

    [Theory]
    [InlineData("status", true)]
    [InlineData("doctor", true)]
    [InlineData("doctor", false)]
    public async Task InterruptStopsPendingChecksAndReturnsOneCancellation(string verb, bool holdProcess)
    {
        using var terminal = new TerminalCapture();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var process = new TaskCompletionSource<CancellationToken>(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource<ProcessResult?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var serverCheck = new PendingDiscovery();
        using var http = new HttpClient(serverCheck);
        var diagnostics = new MachineDiagnostics(profile, (_, _, cancellation) =>
        {
            process.SetResult(cancellation);
            return holdProcess ? release.Task.WaitAsync(cancellation) : Task.FromResult(clock);
        }, () => new SnapshotHelper(client!), new Discovery(http, retryDelays: []));
        var host = new AccountHost(profile, "device", false, new Random(1), TimeProvider.System, (_, _, _) => throw new InvalidOperationException());
        var app = new CliApp(terminal, () => 0, "1.2.3", diagnostics, host);
        var running = app.RunAsync([verb, "--json"], stop.Token);
        try
        {
            var started = await process.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
            var discovery = verb == "doctor"
                ? await serverCheck.Started.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)
                : CancellationToken.None;
            await stop.CancelAsync();
            Assert.True(started.IsCancellationRequested);
            Assert.Equal(ExitCode.Cancelled, await running.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken));
            if (verb == "doctor") Assert.True(discovery.IsCancellationRequested);
            Assert.Empty(terminal.Error.ToString()!);
            using var json = JsonDocument.Parse(terminal.Output.ToString()!);
            Assert.Equal("cancelled", json.RootElement.GetProperty("error").GetProperty("code").GetString());
        }
        finally
        {
            release.TrySetResult(null);
        }
    }

    private sealed class PendingDiscovery : HttpMessageHandler
    {
        public TaskCompletionSource<CancellationToken> Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Started.SetResult(cancellationToken);
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            throw new InvalidOperationException();
        }
    }

    [Fact]
    public async Task StatusBeforeSetupShowsMissingHelperAndDoesNotCreateState()
    {
        service = null;

        var run = await RunAsync("status", "--check");

        Assert.Equal(3, run.Code);
        Assert.Equal("""
            FUTO Backups isn't set up on this machine.
            The state of the futo-backups.service unit is unknown.
            Optional disk snapshot helper not detected. Backups can read live files. Install futo-backups-helper for supported volumes.
            Run futo-backups-cli setup to get started.

            """.ReplaceLineEndings("\n"), run.Output);
        Assert.Empty(run.Error);
        Assert.Empty(root.EnumerateFileSystemInfos());
    }

    [Theory]
    [InlineData("active", 0, 0)]
    [InlineData("reloading", 0, 0)]
    [InlineData("inactive", 3, 1)]
    [InlineData("unknown", 4, 1)]
    [InlineData("", 1, 1)]
    public async Task StatusCheckRequiresTheUnitToBeActive(string state, int processCode, int expected)
    {
        SetUp();
        SetUpBackup("system", AppWorld.RepositoryId);
        service = new ProcessResult(processCode, state);

        Assert.Equal(expected, (await RunAsync("status", "--check")).Code);
        Assert.Equal(0, (await RunAsync("status")).Code);
    }

    [Fact]
    public async Task StatusShowsOnlyTheVersionReportedByAnOldHelper()
    {
        await ServeHelperAsync("0.0.1", protocol: null);

        var run = await RunAsync("status", "--json");

        Assert.Equal(3, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var status = json.RootElement.GetProperty("result");
        Assert.False(status.GetProperty("setUp").GetBoolean());
        Assert.Equal("active", status.GetProperty("service").GetString());
        Assert.Equal("Run futo-backups-cli setup to get started.", status.GetProperty("hint").GetString());
        var helper = status.GetProperty("helper");
        Assert.Equal("too-old", helper.GetProperty("status").GetString());
        Assert.Equal("0.0.1", helper.GetProperty("version").GetString());
        Assert.False(helper.TryGetProperty("protocol", out _));
    }

    [Theory]
    [InlineData("1.0.0", 2u, "too-old")]
    [InlineData("0.0.1", 3u, "ready")]
    [InlineData("0.1.0", 4u, "ready")]
    public async Task StatusUsesTheHelpersReportedProtocolForCompatibility(string version, uint protocol, string expected)
    {
        await ServeHelperAsync(version, protocol);

        var run = await RunAsync("status", "--json");

        Assert.Equal(3, run.Code);
        using var json = JsonDocument.Parse(run.Output);
        var helper = json.RootElement.GetProperty("result").GetProperty("helper");
        Assert.Equal(expected, helper.GetProperty("status").GetString());
        Assert.Equal(version, helper.GetProperty("version").GetString());
        Assert.Equal(protocol, helper.GetProperty("protocol").GetUInt32());
    }

    [Fact]
    public async Task ARefusedProtocolReadLeavesTheHelperStateUnknownAndDoctorContinues()
    {
        server = await bus!.ConnectAsync();
        await new FakeSnapshotHelper { ProtocolError = (SnapshotHelper.AccessDeniedError, "denied") }.ServeAsync(server);

        var run = await RunAsync("doctor");

        Assert.Equal(1, run.Code);
        Assert.Contains("helper [failed] The disk snapshot helper's version or protocol couldn't be determined.", run.Output, StringComparison.Ordinal);
        Assert.Contains("clock [ok]", run.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task UnreachableBusDoesNotMeanTheHelperIsMissing()
    {
        await bus!.DisposeAsync();
        bus = null;

        var run = await RunAsync("status", "--json");

        Assert.Equal(3, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var helper = json.RootElement.GetProperty("result").GetProperty("helper");
        Assert.Equal("unknown", helper.GetProperty("status").GetString());
        Assert.False(helper.TryGetProperty("version", out _));
    }

    [Fact]
    public async Task DoctorShowsAllChecksInOrderBeforeSetup()
    {
        service = new ProcessResult(3, "inactive\n");
        await ServeHelperAsync("0.1.0");

        var run = await RunAsync("doctor");

        Assert.Equal(0, run.Code);
        Assert.Equal("""
            helper [ok] The disk snapshot helper is version 0.1.0 and supports protocol 3.
            service [skipped] The futo-backups.service unit can be checked after setup.
            server [ok] Server discovery over HTTPS succeeded at meta.futo.cloud.
            clock [ok] The system clock is synchronised.
            secrets [skipped] Secrets storage will be checked after setup.

            """.ReplaceLineEndings("\n"), run.Output);
        Assert.Empty(run.Error);
        Assert.Empty(root.EnumerateFileSystemInfos());
    }

    [Fact]
    public async Task MissingOptionalHelperAloneIsAWarning()
    {
        var run = await RunAsync("doctor");
        Assert.Equal(0, run.Code);
        Assert.Contains("helper [warning]", run.Output, StringComparison.Ordinal);
        Assert.Contains("live files", run.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DoctorContinuesAfterFailuresAndReportsUnavailableChecks()
    {
        SetUp();
        service = new ProcessResult(3, "inactive\n");
        clock = null;
        httpStatus = HttpStatusCode.ServiceUnavailable;

        var run = await RunAsync("doctor", "--json");

        Assert.Equal(1, run.Code);
        Assert.Empty(run.Error);
        using var json = JsonDocument.Parse(run.Output);
        var checks = json.RootElement.GetProperty("result").GetProperty("checks").EnumerateArray();
        Assert.Collection(checks,
            row => Check(row, "helper", "warning", "Optional disk snapshot helper not detected. Backups can read live files. Install futo-backups-helper for supported volumes."),
            row => Check(row, "service", "failed", "The futo-backups.service unit is inactive."),
            row => Check(row, "server", "failed", "Server discovery over HTTPS failed at meta.futo.cloud."),
            row => Check(row, "clock", "skipped", "Clock synchronisation information isn't available."),
            row => Check(row, "secrets", "skipped", "The private directory hasn't been created."));
    }

    [Theory]
    [InlineData("0.1.0", 2u, "helper [failed] The disk snapshot helper is version 0.1.0 and uses protocol 2, but this app needs protocol 3 or later.")]
    [InlineData("0.1.0", null, "helper [failed] The disk snapshot helper is version 0.1.0 and reports no protocol, but this app needs protocol 3 or later.")]
    [InlineData("", 3u, "helper [failed] The disk snapshot helper's version or protocol couldn't be determined.")]
    public async Task DoctorFailsWhenTheHelperIsOutdatedOrUnidentified(string version, uint? protocol, string message)
    {
        await ServeHelperAsync(version, protocol);

        var run = await RunAsync("doctor");

        Assert.Equal(1, run.Code);
        Assert.Contains(message, run.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DoctorWarnsAboutAnUnsynchronisedClockAndSkipsAnUnavailableService()
    {
        SetUp();
        await ServeHelperAsync("0.1.0");
        clock = new ProcessResult(0, "no\n");
        service = null;

        var run = await RunAsync("doctor");

        Assert.Equal(0, run.Code);
        Assert.Contains("clock [warning] The system clock is out of sync.", run.Output, StringComparison.Ordinal);
        Assert.Contains("service [skipped] The state of the futo-backups.service unit is unknown.", run.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DoctorRejectsAnInvalidDiscoveryDocumentDespiteHttpSuccess()
    {
        await ServeHelperAsync("0.1.0");
        discoveryDocument = """{"api_root":"http://api.example.test"}""";

        var run = await RunAsync("doctor");

        Assert.Equal(1, run.Code);
        Assert.Contains("server [failed] Server discovery over HTTPS failed at meta.futo.cloud.", run.Output, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(UnixFileMode.None, UnixFileMode.None, 0, Verbs.Ok)]
    [InlineData(UnixFileMode.GroupExecute, UnixFileMode.None, 1, Verbs.Failed)]
    [InlineData(UnixFileMode.None, UnixFileMode.OtherRead, 1, Verbs.Failed)]
    public async Task DoctorChecksTheModesOfTheFileOnlyStore(UnixFileMode extraDirectoryMode, UnixFileMode extraFileMode, int expectedCode, string expectedStatus)
    {
        await ServeHelperAsync("0.1.0");
        SetUp();
        profile.OpenSecrets().Set(SecretKey.AccessToken, "test token");
        File.SetUnixFileMode(profile.PrivateDirectory, File.GetUnixFileMode(profile.PrivateDirectory) | extraDirectoryMode);
        File.SetUnixFileMode(profile.SecretsFile, File.GetUnixFileMode(profile.SecretsFile) | extraFileMode);

        var run = await RunAsync("doctor");

        Assert.Equal(expectedCode, run.Code);
        Assert.Contains($"secrets [{expectedStatus}]", run.Output, StringComparison.Ordinal);
        Assert.Equal("test token", profile.OpenSecrets().Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task DoctorSkipsMissingSecretsStorageWithoutCreatingIt()
    {
        await ServeHelperAsync("0.1.0");
        SetUp();

        var run = await RunAsync("doctor");

        Assert.Equal(0, run.Code);
        Assert.Contains("service [ok] The futo-backups.service unit is active.", run.Output, StringComparison.Ordinal);
        Assert.Contains("secrets [skipped] The private directory hasn't been created.", run.Output, StringComparison.Ordinal);
        Assert.False(Directory.Exists(profile.PrivateDirectory));
    }

    [Fact]
    public async Task DoctorRejectsASymlinkEvenWhenItsTargetIsPrivate()
    {
        await ServeHelperAsync("0.1.0");
        SetUp();
        profile.OpenSecrets().Set(SecretKey.AccessToken, "test token");
        var target = Path.Combine(profile.PrivateDirectory, "target");
        File.Move(profile.SecretsFile, target);
        File.CreateSymbolicLink(profile.SecretsFile, target);

        var run = await RunAsync("doctor");

        Assert.Equal(1, run.Code);
        Assert.Contains("secrets [failed]", run.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task StatusRefusesUnreadableMachineSettingsWithoutPrintingTheirContents()
    {
        SetUp();
        File.WriteAllText(profile.MachineFile, """{"version":2,"private":"sensitive-value"}""");
        var run = await RunAsync("status", "--json");
        Assert.Equal(ExitCode.Storage, run.Code);
        Assert.DoesNotContain("sensitive-value", run.Output + run.Error, StringComparison.Ordinal);
    }

    private void SetUp()
    {
        Directory.CreateDirectory(profile.StateDirectory);
        var settings = MachineSettings.From(new AppConfig
        {
            Host = "server",
            AccountId = "user-1",
            TelemetryConsentedAt = DateTimeOffset.UnixEpoch,
            RecoveryKeyConfirmedAt = DateTimeOffset.UnixEpoch,
        });
        File.WriteAllText(profile.MachineFile, JsonSerializer.Serialize(settings, MachineJson.Default.MachineSettings));
    }

    private void SetUpBackup(string name, string id, RunRecord? lastRun = null, bool paused = false)
    {
        PrivateStorage.EnsureDirectory(profile.BackupsDirectory);
        PrivateStorage.EnsureDirectory(profile.BackupDirectory(name));
        var config = MachineSettings.Load(profile).Overlay(new AppConfig
        {
            Folders = [root.FullName],
            OnboardingCompletedAt = DateTimeOffset.UtcNow,
            RepositoryId = id,
            Schedule = Schedule.Hourly,
            SchedulePaused = paused,
            LastRun = lastRun,
            KeepAwake = false,
        });
        profile.Store(name).Save(config);
        repositories.Add(new RemoteRepository(id, name, false, "connection-1", "linux"));
        var secrets = profile.OpenSecrets();
        secrets.Set(SecretKey.AccessToken, "test-session");
        secrets.Set(SecretKey.MasterKey, EngineFixture.MasterKey);
    }

    [Fact]
    public async Task OneShotStatusReportsUnmetConditionsWithoutStartingOrReschedulingTheBackup()
    {
        SetUp();
        var now = DateTimeOffset.UtcNow;
        var last = new RunRecord { StartedAt = now.AddHours(-3), FinishedAt = now.AddHours(-2), Status = BackupStatus.Complete };
        SetUpBackup("system", AppWorld.RepositoryId, last);
        var store = profile.Store("system");
        var config = ProfileState.Load(profile).Select("system").Config with { Conditions = new BackupConditions { Ethernet = true } };
        store.Save(config);
        var report = await RunAsync("status", "--json");
        Assert.Equal(ExitCode.Done, report.Code);
        using var document = JsonDocument.Parse(report.Output);
        var backup = document.RootElement.GetProperty("result").GetProperty("backups")[0];
        Assert.Equal("ethernet", backup.GetProperty("waitingFor")[0].GetString());
        Assert.Contains("ethernet", (await RunAsync("status")).Output, StringComparison.Ordinal);
        var unchanged = ProfileState.Load(profile).Select("system").Config;
        Assert.Equal(last, unchanged.LastRun);
        Assert.Null(unchanged.WaitingForConditionsSince);
    }

    [Fact]
    public async Task MonitoringChecksOnlyTheSelectedBackupAndNeverStartsADueBackup()
    {
        SetUp();
        var now = DateTimeOffset.UtcNow;
        var complete = new RunRecord { StartedAt = now.AddHours(-2), FinishedAt = now.AddMinutes(-100), Status = BackupStatus.Complete };
        SetUpBackup("alpha", "repo-a", complete, paused: true);
        SetUpBackup("system", "repo-b", complete);
        var all = await RunAsync("status", "--json", "--check");
        Assert.Equal(ExitCode.Failed, all.Code);
        using var document = JsonDocument.Parse(all.Output);
        var backups = document.RootElement.GetProperty("result").GetProperty("backups");
        Assert.Equal(2, backups.GetArrayLength());
        Assert.Equal("alpha", backups[0].GetProperty("name").GetString());
        Assert.True(backups[0].GetProperty("paused").GetBoolean());
        Assert.False(backups[0].GetProperty("overdue").GetBoolean());
        Assert.False(backups[0].TryGetProperty("nextRun", out _));
        Assert.True(backups[1].GetProperty("overdue").GetBoolean());
        Assert.Equal("complete", backups[1].GetProperty("lastRun").GetProperty("status").GetString());
        Assert.Equal(ExitCode.Done, (await RunAsync("status", "--check", "-b", "alpha")).Code);
        Assert.Equal(ExitCode.NotFound, (await RunAsync("status", "-b", "missing")).Code);
        var human = await RunAsync("status");
        Assert.Equal(ExitCode.Done, human.Code);
        Assert.Contains("Backup overdue since", human.Output, StringComparison.Ordinal);
        Assert.Equal(complete, ProfileState.Load(profile).Select("system").Config.LastRun);
    }

    [Theory]
    [InlineData(BackupStatus.Failed, ExitCode.Failed)]
    [InlineData(BackupStatus.Incomplete, ExitCode.Failed)]
    [InlineData(BackupStatus.Warn, ExitCode.Done)]
    [InlineData(BackupStatus.Complete, ExitCode.Done)]
    public async Task MonitoringDistinguishesBackupFailuresFromWarnings(BackupStatus status, int expected)
    {
        SetUp();
        var now = DateTimeOffset.UtcNow;
        SetUpBackup("system", AppWorld.RepositoryId, new RunRecord
        {
            StartedAt = now.AddMinutes(-5),
            FinishedAt = now,
            Status = status,
            Message = "test-session",
        });
        var run = await RunAsync("status", "--check", "--json");
        Assert.Equal(expected, run.Code);
        Assert.DoesNotContain("test-session", run.Output + run.Error, StringComparison.Ordinal);
        Assert.Equal(ExitCode.Done, (await RunAsync("status")).Code);
        profile.OpenSecrets().Delete(SecretKey.AccessToken);
        Assert.Equal(ExitCode.Failed, (await RunAsync("status", "--check")).Code);
    }

    private async Task ServeHelperAsync(string version, uint? protocol = 3)
    {
        server = await bus!.ConnectAsync();
        await new FakeSnapshotHelper { Version = version, Protocol = protocol }.ServeAsync(server);
    }

    private async Task<(int Code, string Output, string Error)> RunAsync(params string[] args)
    {
        using var terminal = new TerminalCapture();
        using var http = new HttpClient(new FakeDiscoveryHandler(httpStatus, discoveryDocument));
        var diagnostics = new MachineDiagnostics(profile, LaunchAsync, () => new SnapshotHelper(client!), new Discovery(http, retryDelays: []));
        var host = new AccountHost(profile, "device", false, new Random(1), TimeProvider.System,
            (_, _, secrets) => new InstanceServices(new FakeEngine(), new FakeAccount(secrets)
            {
                Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>(repositories),
            }));
        var app = new CliApp(terminal, () => 0, "1.2.3", diagnostics, host);
        var code = await app.RunAsync(args);
        return (code, terminal.Output.ToString()!, terminal.Error.ToString()!);
    }

    private Task<ProcessResult?> LaunchAsync(string executable, IReadOnlyList<string> arguments, CancellationToken cancellation)
    {
        if (executable == "/usr/bin/systemctl")
        {
            Assert.Equal(["is-active", "futo-backups.service"], arguments);
            return Task.FromResult(service);
        }

        Assert.Equal("/usr/bin/timedatectl", executable);
        Assert.Equal(["show", "--property=NTPSynchronized", "--value"], arguments);
        return Task.FromResult(clock);
    }

    private static void Check(JsonElement row, string id, string status, string message)
    {
        Assert.Equal(id, row.GetProperty("id").GetString());
        Assert.Equal(status, row.GetProperty("status").GetString());
        Assert.Equal(message, row.GetProperty("message").GetString());
    }
}
