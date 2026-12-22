using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;

namespace FutoBackups.Core.Engine;

public sealed partial class BackupEngine
{
    internal static readonly TimeSpan StoppedTestHoldsItsPlace = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan AskAgainAfter = TimeSpan.FromSeconds(5);

    private SpeedTestRun? speedTest;
    private DateTimeOffset? speedTestStoppedAt;

    private ISpeedTestRunning SpeedTests => Environment.SpeedTests ?? throw new EngineException(EngineError.MissingHelper);

    public async Task<SpeedTestResult> TestSpeedAsync(AppConfig config, SpeedTestTrigger trigger, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default)
    {
        var token = AccessToken();
        var run = await StartSpeedTestAsync(trigger, cancellation);
        try
        {
            var server = await ServerInfoAsync(config.ServerUrl, run.Stop);
            var serverConfig = config.RepositoryId is { } repositoryId
                ? await RepositoryConfigAsync(server, repositoryId, token, run.Stop)
                : server.ConfigFor(null, null);
            var request = new SpeedTestRequest(server.ApiRoot, token, ResolvedConnections(config, serverConfig, Environment.ProcessorCount), trigger);
            return await RunWhenPlaceIsFreeAsync(request, onEvent, run.Stop);
        }
        catch (OperationCanceledException) when (run.Stop.IsCancellationRequested)
        {
            speedTestStoppedAt = Environment.Now();
            if (run.StoppedFor is { } reason) throw new SpeedTestException(reason);
            throw;
        }
        finally
        {
            run.End();
        }
    }

    public Task<byte[]> DrawSpeedTestAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default) =>
        SpeedTests.DrawAsync(result, theme, cancellation);

    private async Task<SpeedTestResult> RunWhenPlaceIsFreeAsync(SpeedTestRequest request, Action<SpeedTestEvent> onEvent, CancellationToken cancellation)
    {
        while (true)
        {
            try
            {
                return await SpeedTests.RunAsync(request, onEvent, cancellation);
            }
            catch (SpeedTestException error) when (error.Failure == SpeedTestFailure.AlreadyQueued && Environment.Now() - speedTestStoppedAt < StoppedTestHoldsItsPlace)
            {
                await Environment.Sleep(error.RetryAfter ?? AskAgainAfter, cancellation);
            }
        }
    }

    private async Task<SpeedTestRun> StartSpeedTestAsync(SpeedTestTrigger trigger, CancellationToken cancellation)
    {
        while (true)
        {
            SpeedTestRun other;
            lock (gate)
            {
                if (running) throw new EngineException(EngineError.Busy);
                if (speedTest is null) return speedTest = new SpeedTestRun(this, trigger, new CancellationTokenSource(), cancellation);
                other = speedTest;
            }

            if (trigger == SpeedTestTrigger.Automatic || other.Trigger == SpeedTestTrigger.Manual) throw new SpeedTestException(SpeedTestFailure.AlreadyQueued);
            await other.StopForAsync(SpeedTestFailure.ManualTestStarted);
        }
    }

    private Task StopSpeedTestAsync(SpeedTestFailure reason)
    {
        lock (gate)
        {
            return speedTest?.StopForAsync(reason) ?? Task.CompletedTask;
        }
    }

    private sealed class SpeedTestRun
    {
        private readonly BackupEngine engine;
        private readonly CancellationTokenSource stop;
        private readonly CancellationTokenRegistration cancelled;
        private readonly TaskCompletionSource finished = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public SpeedTestRun(BackupEngine engine, SpeedTestTrigger trigger, CancellationTokenSource stop, CancellationToken cancellation)
        {
            this.engine = engine;
            this.stop = stop;
            Trigger = trigger;
            cancelled = cancellation.Register(() => _ = stop.CancelAsync());
        }

        public SpeedTestTrigger Trigger { get; }

        public CancellationToken Stop => stop.Token;

        public SpeedTestFailure? StoppedFor { get; private set; }

        public Task StopForAsync(SpeedTestFailure reason)
        {
            StoppedFor ??= reason;
            _ = stop.CancelAsync();
            return finished.Task;
        }

        public void End()
        {
            cancelled.Dispose();
            lock (engine.gate)
            {
                engine.speedTest = null;
            }

            finished.SetResult();
        }
    }
}
