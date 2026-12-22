namespace FutoBackups.Core.SpeedTests;

public enum SpeedTestFailure
{
    AlreadyQueued,
    Cooldown,
    QueueFull,
    NotNeeded,
    Unavailable,
    NotAllowed,
    Expired,
    Network,
    UpdateNeeded,
    CouldNotStart,
    Stopped,
    Interrupted,
    BackupStarted,
    RestoreStarted,
    ManualTestStarted,
}

public sealed class SpeedTestException(SpeedTestFailure failure, TimeSpan? retryAfter = null)
    : PlainMessageException(SpeedTestText.Failure(failure, retryAfter))
{
    public SpeedTestFailure Failure { get; } = failure;

    public TimeSpan? RetryAfter { get; } = retryAfter;
}
