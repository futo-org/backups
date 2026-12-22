using FutoBackups.Core.Engine;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Tests.SpeedTests;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Engine;

public sealed class SpeedTestConflictTests
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    private static Task<SpeedTestResult> TestAsync(BackupEngine engine, SpeedTestTrigger trigger = SpeedTestTrigger.Manual, CancellationToken? cancellation = null) =>
        engine.TestSpeedAsync(EngineFixture.Config, trigger, _ => { }, cancellation ?? Cancellation);

    private static EngineFixture Fixture(FakeSpeedTests tests, Func<TimeSpan, CancellationToken, Task>? sleep = null) =>
        new(configure: environment => environment with { SpeedTests = tests, Sleep = sleep ?? environment.Sleep });

    private static List<string> RecordOverlaps(EngineFixture fixture, FakeSpeedTests tests)
    {
        List<string> overlaps = [];
        fixture.Restic.Handler = (invocation, _, _) =>
        {
            if (tests.IsRunning) overlaps.Add(invocation.Arguments[0]);
            return Task.FromResult(new ResticResult(0, string.Empty, string.Empty));
        };
        return overlaps;
    }

    [Fact]
    public async Task ATestUsesTheTokenTheServerAndTheConnectionsOfABackup()
    {
        var tests = new FakeSpeedTests();
        var fixture = Fixture(tests);
        var config = EngineFixture.Config with { UploadConnections = 24 };

        await fixture.Engine.TestSpeedAsync(config, SpeedTestTrigger.Automatic, _ => { }, Cancellation);
        await fixture.Engine.TestSpeedAsync(config with { UploadConnections = null }, SpeedTestTrigger.Manual, _ => { }, Cancellation);

        var server = new Uri("https://api.example/");
        var automatic = BackupEngine.ResolvedConnections(config with { UploadConnections = null }, new ServerInfo(server, 16, "8").ConfigFor(null, null), 4);
        Assert.Equal(
            [new SpeedTestRequest(server, "token", 24, SpeedTestTrigger.Automatic), new SpeedTestRequest(server, "token", automatic, SpeedTestTrigger.Manual)],
            tests.Requests);
    }

    [Fact]
    public async Task ABackupStopsTheTestBeforeItMovesAnyData()
    {
        var tests = new FakeSpeedTests { Hold = true };
        var fixture = Fixture(tests);
        var testing = TestAsync(fixture.Engine);
        await tests.Started.Task;

        var overlaps = RecordOverlaps(fixture, tests);
        var backup = fixture.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: Cancellation);

        Assert.Equal(SpeedTestFailure.BackupStarted, (await Assert.ThrowsAsync<SpeedTestException>(() => testing)).Failure);
        await backup;
        Assert.NotEmpty(fixture.Restic.Commands);
        Assert.Empty(overlaps);
    }

    [Fact]
    public async Task ARestoreStopsTheTest()
    {
        var tests = new FakeSpeedTests { Hold = true };
        var fixture = Fixture(tests);
        var testing = TestAsync(fixture.Engine);
        await tests.Started.Task;

        var overlaps = RecordOverlaps(fixture, tests);
        var restore = fixture.Engine.RestoreAsync(EngineFixture.Config, "snapshot", [new RestoreItem("/home/test/Documents", Path.GetTempPath())], _ => { }, cancellation: Cancellation);

        Assert.Equal(SpeedTestFailure.RestoreStarted, (await Assert.ThrowsAsync<SpeedTestException>(() => testing)).Failure);
        await ((Task)restore).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing | ConfigureAwaitOptions.ContinueOnCapturedContext);
        Assert.NotEmpty(fixture.Restic.Commands);
        Assert.Empty(overlaps);
    }

    [Fact]
    public async Task ATestIsRefusedWhileABackupRuns()
    {
        var tests = new FakeSpeedTests();
        var fixture = Fixture(tests);
        var refusals = new List<EngineError>();

        await fixture.Engine.BackupAsync(
            EngineFixture.Config,
            _ =>
            {
                if (refusals.Count == 0) refusals.Add(Assert.Throws<EngineException>(() => TestAsync(fixture.Engine).GetAwaiter().GetResult()).Error);
            },
            cancellation: Cancellation);

        Assert.Equal([EngineError.Busy], refusals);
        Assert.Empty(tests.Requests);
    }

    [Fact]
    public async Task AManualTestTakesOverFromTheAutomaticOne()
    {
        var tests = new FakeSpeedTests { Hold = true };
        var fixture = Fixture(tests);
        var automatic = TestAsync(fixture.Engine, SpeedTestTrigger.Automatic);
        await tests.Started.Task;
        tests.Hold = false;

        await TestAsync(fixture.Engine);

        Assert.Equal(SpeedTestFailure.ManualTestStarted, (await Assert.ThrowsAsync<SpeedTestException>(() => automatic)).Failure);
        Assert.Equal([SpeedTestTrigger.Automatic, SpeedTestTrigger.Manual], tests.Requests.Select(request => request.Trigger));
    }

    [Theory]
    [InlineData(SpeedTestTrigger.Manual, SpeedTestTrigger.Manual)]
    [InlineData(SpeedTestTrigger.Manual, SpeedTestTrigger.Automatic)]
    [InlineData(SpeedTestTrigger.Automatic, SpeedTestTrigger.Automatic)]
    public async Task AnyOtherSecondTestIsRefused(SpeedTestTrigger first, SpeedTestTrigger second)
    {
        var tests = new FakeSpeedTests { Hold = true };
        var fixture = Fixture(tests);
        using var stop = new CancellationTokenSource();
        var testing = TestAsync(fixture.Engine, first, stop.Token);
        await tests.Started.Task;

        var error = await Assert.ThrowsAsync<SpeedTestException>(() => TestAsync(fixture.Engine, second));

        Assert.Equal(SpeedTestFailure.AlreadyQueued, error.Failure);
        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => testing);
    }

    [Fact]
    public async Task ATestStartedRightAfterACancelledOneWaitsForItsPlace()
    {
        var tests = new FakeSpeedTests { Hold = true };
        List<TimeSpan> waits = [];
        var fixture = Fixture(tests, (time, _) =>
        {
            waits.Add(time);
            return Task.CompletedTask;
        });
        using var stop = new CancellationTokenSource();
        var cancelled = TestAsync(fixture.Engine, cancellation: stop.Token);
        await tests.Started.Task;
        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
        tests.Hold = false;
        tests.Failures.Enqueue(new SpeedTestException(SpeedTestFailure.AlreadyQueued, TimeSpan.FromSeconds(3)));

        await TestAsync(fixture.Engine);

        Assert.Equal([TimeSpan.FromSeconds(3)], waits);
    }

    [Fact]
    public async Task ATestOnAnotherComputerIsNotWaitedFor()
    {
        var tests = new FakeSpeedTests();
        tests.Failures.Enqueue(new SpeedTestException(SpeedTestFailure.AlreadyQueued, TimeSpan.FromSeconds(3)));

        var error = await Assert.ThrowsAsync<SpeedTestException>(() => TestAsync(Fixture(tests).Engine));

        Assert.Equal(SpeedTestFailure.AlreadyQueued, error.Failure);
    }

    [Fact]
    public async Task ATestCanFollowAFailedOne()
    {
        var tests = new FakeSpeedTests();
        tests.Failures.Enqueue(new SpeedTestException(SpeedTestFailure.Network));
        var fixture = Fixture(tests);

        await Assert.ThrowsAsync<SpeedTestException>(() => TestAsync(fixture.Engine));

        Assert.NotNull(await TestAsync(fixture.Engine));
    }

    private sealed class FakeSpeedTests : ISpeedTestRunning
    {
        public List<SpeedTestRequest> Requests { get; } = [];

        public Queue<SpeedTestException> Failures { get; } = [];

        public bool Hold { get; set; }

        public bool IsRunning { get; private set; }

        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<SpeedTestResult> RunAsync(SpeedTestRequest request, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default)
        {
            Requests.Add(request);
            if (Failures.TryDequeue(out var failure)) throw failure;
            if (!Hold) return SpeedTestSamples.Result();
            IsRunning = true;
            Started.TrySetResult();
            try
            {
                await Task.Delay(Timeout.Infinite, cancellation);
                throw new InvalidOperationException("The test was not cancelled.");
            }
            catch (OperationCanceledException)
            {
                await Task.Delay(50, CancellationToken.None);
                throw;
            }
            finally
            {
                IsRunning = false;
            }
        }

        public Task<byte[]> DrawAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default) => throw new NotSupportedException();
    }
}
