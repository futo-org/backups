namespace FutoBackups.Core.SpeedTests;

public abstract record SpeedTestState
{
    public static readonly SpeedTestState None = new Idle();

    public sealed record Idle : SpeedTestState;

    public sealed record Starting : SpeedTestState;

    public sealed record Waiting(SpeedTestDirection Direction, int? Position, int? EstimatedWaitSeconds) : SpeedTestState;

    public sealed record Running(SpeedTestDirection Direction, int Connections, long BitsPerSecond, double Fraction) : SpeedTestState;

    public sealed record Cancelling : SpeedTestState;

    public sealed record Failed(string Message, bool MadeWay = false) : SpeedTestState;

    public bool IsActive => this is not (Idle or Failed);
}
