using FutoBackups.Core.SpeedTests;
using FutoBackups.YuccaApi;

namespace FutoBackups.Presentation.Mock;

internal sealed class MockSpeedTests
{
    public const string ConnectionId = "6f1f0c8e-5d0b-4d0a-9c1e-2b7a4e9d3c55";
    public const int Connections = 16;

    private const long LimitBitsPerSecond = 10_000_000_000;
    private const int RunMs = 6000;
    private const int StepMs = 500;

    private static readonly int[] Counts = [4, 8, 16, 32];

    private CancellationTokenSource? running;
    private SpeedTestFailure? stoppedFor;

    public static SpeedTestResult Automatic() => Result("automatic", [Stage(Connections, 412_000_000)], [Stage(Connections, 836_000_000)], DateTimeOffset.Now.AddDays(-3));

    internal static long UploadSpeed(int connections) => 940_000_000L * connections / (connections + 4);

    internal static long DownloadSpeed(int connections) => 2_350_000_000L * connections / (connections + 4);

    public void StopFor(SpeedTestFailure reason)
    {
        if (running is null) return;
        stoppedFor = reason;
        running.Cancel();
    }

    public async Task<SpeedTestResult> RunAsync(int yours, Action<SpeedTestEvent> onEvent, CancellationToken cancellation)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        running = stop;
        stoppedFor = null;
        try
        {
            onEvent(new SpeedTestEvent.Started());
            await Task.Delay(StepMs, stop.Token);
            await WaitAsync(SpeedTestDirection.Upload, onEvent, stop.Token);
            if (MockServices.Fired(MockServices.SpeedTestFails)) throw new SpeedTestException(SpeedTestFailure.Network);
            var counts = Counts.Append(yours).Distinct().Order().ToArray();
            var upload = counts.Select(count => Stage(count, UploadSpeed(count))).ToArray();
            await MeasureAsync(SpeedTestDirection.Upload, upload, onEvent, stop.Token);
            await WaitAsync(SpeedTestDirection.Download, onEvent, stop.Token);
            var download = counts.Select(count => Stage(count, DownloadSpeed(count))).ToArray();
            await MeasureAsync(SpeedTestDirection.Download, download, onEvent, stop.Token);
            return Result("manual", upload, download, DateTimeOffset.Now, yours);
        }
        catch (OperationCanceledException) when (stoppedFor is { } reason)
        {
            throw new SpeedTestException(reason);
        }
        finally
        {
            running = null;
        }
    }

    private static async Task WaitAsync(SpeedTestDirection direction, Action<SpeedTestEvent> onEvent, CancellationToken cancellation)
    {
        for (var position = 3; position > 0; position--)
        {
            onEvent(new SpeedTestEvent.Waiting(direction, position, position * 24));
            do
            {
                await Task.Delay(StepMs, cancellation);
            }
            while (MockServices.IsArmed(MockServices.SpeedTestWaits));
        }
    }

    private static async Task MeasureAsync(SpeedTestDirection direction, SpeedTestStageResultDto[] stages, Action<SpeedTestEvent> onEvent, CancellationToken cancellation)
    {
        for (var elapsed = 0; elapsed < RunMs; elapsed += StepMs)
        {
            var stage = stages[elapsed * stages.Length / RunMs];
            onEvent(new SpeedTestEvent.Running(direction, (int)stage.Connections, stage.BitsPerSecond, elapsed, RunMs));
            await Task.Delay(StepMs, cancellation);
        }

        foreach (var stage in stages)
        {
            onEvent(new SpeedTestEvent.Measured(direction, new SpeedTestStage((int)stage.Connections, stage.BitsPerSecond), LimitBitsPerSecond));
        }
    }

    private static SpeedTestStageResultDto Stage(int connections, long bitsPerSecond) =>
        new() { Connections = connections, OpenedConnections = connections, BitsPerSecond = bitsPerSecond, Samples = [bitsPerSecond, bitsPerSecond, bitsPerSecond, bitsPerSecond] };

    private static SpeedTestResult Result(string trigger, SpeedTestStageResultDto[] upload, SpeedTestStageResultDto[] download, DateTimeOffset at, int yours = Connections) => SpeedTestResult.From(new SpeedTestResultDto
    {
        Id = Guid.NewGuid(),
        CreatedAt = at,
        Trigger = trigger,
        SiteCode = "mock",
        ConnectionId = Guid.Parse(ConnectionId),
        Connections = yours,
        Upload = new SpeedTestMeasurementDto { RttMs = 23.4, JitterMs = 1.4, LoadedRttMs = 85.2, MaxBitsPerSecond = LimitBitsPerSecond, Stages = upload },
        Download = new SpeedTestMeasurementDto { RttMs = 22.8, JitterMs = 1.1, LoadedRttMs = 40.1, MaxBitsPerSecond = LimitBitsPerSecond, Stages = download },
    });
}
