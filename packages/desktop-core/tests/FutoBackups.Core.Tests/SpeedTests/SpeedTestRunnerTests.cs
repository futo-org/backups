using System.Diagnostics;
using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;

namespace FutoBackups.Core.Tests.SpeedTests;

public sealed class SpeedTestRunnerTests
{
    private static readonly SpeedTestTimeouts Short = new() { Started = TimeSpan.FromMilliseconds(400), Silence = TimeSpan.FromMilliseconds(400), Exit = TimeSpan.FromMilliseconds(400) };

    private static string ResultLine => $$"""echo '{"type":"result","result":{{SpeedTestSamples.Json()}}}'""";

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    private static SpeedTestRequest Request(SpeedTestTrigger trigger = SpeedTestTrigger.Manual) => new(new Uri("https://api.example/api/"), "secret-token", 16, trigger);

    private static async Task<SpeedTestException> FailureAsync(SpeedTestRunner runner) =>
        await Assert.ThrowsAsync<SpeedTestException>(() => runner.RunAsync(Request(), _ => { }, Cancellation));

    [Fact]
    public async Task ATestReportsEachStepAndEndsWithItsResult()
    {
        var process = new FakeSpeedTestProcess(
            FakeSpeedTestProcess.Started,
            """echo '{"type":"waiting","direction":"upload","position":3,"estimatedWaitSeconds":70}'""",
            "echo 'not json'",
            """echo '{"type":"weather","sun":true}'""",
            """echo '{"type":"running","direction":"upload","connections":8}'""",
            """echo '{"type":"running","direction":"upload","connections":8,"bitsPerSecond":731000000,"elapsedMs":7500,"totalMs":21000}'""",
            """echo '{"type":"stage","direction":"upload","connections":8,"openedConnections":8,"bitsPerSecond":731000000,"maxBitsPerSecond":10000000000,"capped":false}'""",
            ResultLine);
        List<SpeedTestEvent> events = [];

        var result = await process.Runner().RunAsync(Request(), events.Add, Cancellation);

        Assert.Equal(
            [
                new SpeedTestEvent.Started(),
                new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 3, 70),
                new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 731_000_000, 7500, 21_000),
                new SpeedTestEvent.Measured(SpeedTestDirection.Upload, new SpeedTestStage(8, 731_000_000), 10_000_000_000),
            ],
            events.Select(happened => happened with { Line = string.Empty }));
        Assert.Equal("""{"type":"started","version":1}""", events[0].Line);
        Assert.Equal(SpeedTestTrigger.Manual, result.Trigger);
        Assert.Equal(SpeedTestSamples.ConnectionId, result.ConnectionId);
        Assert.Equal([new SpeedTestStage(4, 94_000_000), new SpeedTestStage(16, 412_000_000)], result.Upload.Stages);
        Assert.Equal(new SpeedTestStage(16, 971_000_000, true), result.Download?.Fastest);
        Assert.Equal(SpeedTestSamples.Json(), result.Json);
    }

    [Fact]
    public async Task TheSessionTokenAndTheSettingsReachTheProcessButTheTokenIsNotAnArgument()
    {
        var process = new FakeSpeedTestProcess("""echo "$@" >"$folder/arguments" """, """env >"$folder/environment" """, FakeSpeedTestProcess.Started, ResultLine);

        await process.Runner().RunAsync(Request(), _ => { }, Cancellation);

        Assert.Equal("speed-test --connections 16 --cancel-on-stdin-close\n", process.Written("arguments"));
        var environment = process.Written("environment").Split('\n');
        Assert.Contains("RESTIC_PROXY_DEFAULT_SESSION_TOKEN=secret-token", environment);
        Assert.Contains("RESTIC_PROXY_API_URL=https://api.example/api", environment);
        Assert.Contains("RESTIC_PROXY_PORT=0", environment);
        Assert.Contains("RESTIC_PROXY_HEADERS=x-host-app:test-app,x-host-version:1.2.3", environment);
    }

    [Fact]
    public async Task AnAutomaticTestSaysThatItIsAutomatic()
    {
        var process = new FakeSpeedTestProcess("""echo "$@" >"$folder/arguments" """, FakeSpeedTestProcess.Started, ResultLine);

        await process.Runner().RunAsync(Request(SpeedTestTrigger.Automatic), _ => { }, Cancellation);

        Assert.Equal("speed-test --connections 16 --cancel-on-stdin-close --automatic\n", process.Written("arguments"));
    }

    [Theory]
    [InlineData(":")]
    [InlineData("""echo '{"type":"ready","address":"127.0.0.1:5000"}'""")]
    public async Task AnOldProxyThatStartsNormallyIsKilledAndNeedsAnUpdate(string firstLine)
    {
        var process = new FakeSpeedTestProcess("""echo $$ >"$folder/pid" """, firstLine, "exec sleep 60");

        var error = await FailureAsync(process.Runner(Short with { Started = TimeSpan.FromSeconds(2), Exit = TimeSpan.FromSeconds(30) }));

        Assert.Equal(SpeedTestFailure.UpdateNeeded, error.Failure);
        AssertGone(process.Written("pid"));
    }

    [Fact]
    public async Task AProcessThatEndsWithoutAResultIsAProblem()
    {
        var process = new FakeSpeedTestProcess(FakeSpeedTestProcess.Started, "exit 2");

        Assert.Equal(SpeedTestFailure.Stopped, (await FailureAsync(process.Runner())).Failure);
    }

    [Theory]
    [InlineData("already_queued", 5, SpeedTestFailure.AlreadyQueued)]
    [InlineData("cooldown", 60, SpeedTestFailure.Cooldown)]
    [InlineData("queue_full", null, SpeedTestFailure.QueueFull)]
    [InlineData("not_needed", null, SpeedTestFailure.NotNeeded)]
    [InlineData("unavailable", null, SpeedTestFailure.Unavailable)]
    [InlineData("not_allowed", null, SpeedTestFailure.NotAllowed)]
    [InlineData("expired", null, SpeedTestFailure.Expired)]
    [InlineData("network", null, SpeedTestFailure.Network)]
    [InlineData("a_new_reason", null, SpeedTestFailure.Stopped)]
    public async Task AnErrorKeepsItsReason(string reason, int? retryAfterSeconds, SpeedTestFailure expected)
    {
        var retry = retryAfterSeconds?.ToString(CultureInfo.InvariantCulture) ?? "null";
        var process = new FakeSpeedTestProcess(FakeSpeedTestProcess.Started, $$"""echo '{"type":"error","reason":"{{reason}}","message":"no","retryAfterSeconds":{{retry}}}'""", "exit 1");

        var error = await FailureAsync(process.Runner());

        Assert.Equal(expected, error.Failure);
        Assert.Equal(retryAfterSeconds, error.RetryAfter?.TotalSeconds);
    }

    [Fact]
    public async Task CancellingClosesStandardInputAndLetsTheProcessLeaveTheQueue()
    {
        var process = new FakeSpeedTestProcess(FakeSpeedTestProcess.Started, "cat >/dev/null", """echo left >"$folder/left" """, "exit 130");
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => process.Runner().RunAsync(Request(), _ => stop.Cancel(), stop.Token));

        Assert.Equal("left\n", process.Written("left"));
    }

    [Fact]
    public async Task AProcessThatIgnoresCancellingIsKilled()
    {
        var process = new FakeSpeedTestProcess("""echo $$ >"$folder/pid" """, FakeSpeedTestProcess.Started, "exec sleep 60");
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => process.Runner(Short with { Started = TimeSpan.FromSeconds(30) }).RunAsync(Request(), _ => stop.Cancel(), stop.Token));

        AssertGone(process.Written("pid"));
    }

    [Fact]
    public async Task AProcessThatWasCancelledFromOutsideIsNotAFailure()
    {
        var process = new FakeSpeedTestProcess(FakeSpeedTestProcess.Started, "exit 130");

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => process.Runner().RunAsync(Request(), _ => { }, Cancellation));
    }

    [Fact]
    public async Task ATestThatGoesQuietIsInterrupted()
    {
        var process = new FakeSpeedTestProcess(FakeSpeedTestProcess.Started, "cat >/dev/null");

        Assert.Equal(SpeedTestFailure.Interrupted, (await FailureAsync(process.Runner(Short with { Started = TimeSpan.FromSeconds(30) }))).Failure);
    }

    [Fact]
    public async Task ATestDoesNotGoOnAfterTheComputerSlept()
    {
        var process = new FakeSpeedTestProcess(FakeSpeedTestProcess.Started, """while [ ! -e "$folder/awake" ]; do sleep 0.05; done""", """echo '{"type":"waiting","direction":"upload","position":1,"estimatedWaitSeconds":null}'""", "cat >/dev/null");
        var clock = new SleepingClock(() => File.WriteAllText(process.PathOf("awake"), string.Empty));

        var running = process.Runner(clock: clock).RunAsync(Request(), _ => clock.SleepAfterNextLook(), Cancellation);
        var beforeTheSilenceTimeout = running.WaitAsync(TimeSpan.FromSeconds(30), Cancellation);

        Assert.Equal(SpeedTestFailure.Interrupted, (await Assert.ThrowsAsync<SpeedTestException>(() => beforeTheSilenceTimeout)).Failure);
    }

    [Fact]
    public async Task AMissingProxyCannotStart()
    {
        var runner = new SpeedTestRunner(new ResticProxyCommand(Path.Combine(Path.GetTempPath(), $"missing-{Guid.NewGuid():N}"), [], new ClientHeaders("test-app", "1.2.3")));

        Assert.Equal(SpeedTestFailure.CouldNotStart, (await FailureAsync(runner)).Failure);
    }

    [Theory]
    [InlineData(SpeedTestImageTheme.Dark, "dark")]
    [InlineData(SpeedTestImageTheme.Light, "light")]
    public async Task TheImageIsDrawnFromTheUnchangedResult(SpeedTestImageTheme theme, string expected)
    {
        var process = new FakeSpeedTestProcess("""echo "$@" >"$folder/arguments" """, """cat >"$folder/result" """, "printf 'picture'");

        var image = await process.Runner().DrawAsync(SpeedTestSamples.Result(), theme, Cancellation);

        Assert.Equal("picture"u8, image);
        Assert.Equal($"speed-test-image --theme {expected}\n", process.Written("arguments"));
        Assert.Equal(SpeedTestSamples.Json(), process.Written("result"));
    }

    [Theory]
    [InlineData("exit 1")]
    [InlineData("cat >/dev/null; printf 'half a picture'; exit 1")]
    [InlineData("cat >/dev/null")]
    [InlineData("exec sleep 60")]
    public async Task AnImageThatCannotBeDrawnIsAnError(string step)
    {
        var process = new FakeSpeedTestProcess(step);

        await Assert.ThrowsAsync<PlainMessageException>(() => process.Runner(new SpeedTestTimeouts { Image = TimeSpan.FromMilliseconds(500) }).DrawAsync(SpeedTestSamples.Result(), SpeedTestImageTheme.Dark, Cancellation));
    }

    [Fact]
    public async Task TheBuiltProxyTestsAndDraws()
    {
        var runner = new SpeedTestRunner(new ResticProxyCommand(BuiltHelpers.Locate(Helper.ResticProxy), DesktopPlatform.Current.ResticProxyVariables, new ClientHeaders("test-app", "1.2.3")));
        List<SpeedTestEvent> events = [];

        var error = await Assert.ThrowsAsync<SpeedTestException>(() => runner.RunAsync(Request() with { ApiRoot = new Uri("http://127.0.0.1:9/api/") }, events.Add, Cancellation));
        var image = await runner.DrawAsync(SpeedTestSamples.Result(), SpeedTestImageTheme.Light, Cancellation);

        Assert.IsType<SpeedTestEvent.Started>(Assert.Single(events));
        Assert.Equal(SpeedTestFailure.Network, error.Failure);
        Assert.Equal([0x89, (byte)'P', (byte)'N', (byte)'G'], image[..4]);
    }

    private static void AssertGone(string processId) =>
        Assert.Throws<ArgumentException>(() => Process.GetProcessById(int.Parse(processId, CultureInfo.InvariantCulture)));

    private sealed class SleepingClock(Action onAwake) : TimeProvider
    {
        private TimeSpan slept;
        private bool sleepsNext;

        public override DateTimeOffset GetUtcNow()
        {
            var now = base.GetUtcNow() + slept;
            if (sleepsNext)
            {
                sleepsNext = false;
                slept = TimeSpan.FromHours(1);
                onAwake();
            }

            return now;
        }

        public void SleepAfterNextLook() => sleepsNext = true;
    }
}
