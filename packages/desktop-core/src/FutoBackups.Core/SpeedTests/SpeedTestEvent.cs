namespace FutoBackups.Core.SpeedTests;

public abstract record SpeedTestEvent
{
    public string Line { get; init; } = string.Empty;

    public sealed record Started : SpeedTestEvent;

    public sealed record Waiting(SpeedTestDirection Direction, int? Position, int? EstimatedWaitSeconds) : SpeedTestEvent;

    public sealed record Running(SpeedTestDirection Direction, int Connections, long BitsPerSecond, int ElapsedMs, int TotalMs) : SpeedTestEvent;

    public sealed record Measured(SpeedTestDirection Direction, SpeedTestStage Stage, long MaxBitsPerSecond) : SpeedTestEvent;

    internal sealed record Finished(SpeedTestResult Result) : SpeedTestEvent;

    internal sealed record Failed(SpeedTestFailure Failure, TimeSpan? RetryAfter) : SpeedTestEvent;
}
