namespace FutoBackups.Core.State;

public sealed record BackupRetry(RunRecord Failure, int Attempt, DateTimeOffset At, DateTimeOffset NotAfter)
{
    public static readonly IReadOnlyList<TimeSpan> Delays = [TimeSpan.FromMinutes(2), TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(10), TimeSpan.FromMinutes(15), TimeSpan.FromMinutes(20)];

    public static bool IsWorthRetrying(RunRecord record) =>
        record is { Status: BackupStatus.Failed, Message: { } message }
        && (ConnectionFailures.IsOffline(message) || ConnectionFailure.Unavailable.IsProducedBy(message) || (record.FailedBeforeReading && ConnectionFailures.AsksToTryLater(message)));

    public static BackupRetry? After(BackupRetry? previous, RunRecord failure, DateTimeOffset startedAt, Schedule schedule, DateTimeOffset now, TimeZoneInfo zone, IReadOnlyList<TimeSpan> delays)
    {
        var attempt = (previous?.Attempt ?? 0) + 1;
        if (!IsWorthRetrying(failure) || attempt > delays.Count) return null;
        var firstStartedAt = previous?.Failure.StartedAt ?? startedAt;
        if ((previous?.NotAfter ?? schedule.NextRun(firstStartedAt, firstStartedAt, zone)) is not { } notAfter) return null;
        var at = now + delays[attempt - 1];
        var carried = failure with
        {
            StartedAt = firstStartedAt,
            SnapshotCleanupWarning = failure.SnapshotCleanupWarning ?? previous?.Failure.SnapshotCleanupWarning,
        };
        return at < notAfter ? new BackupRetry(carried, attempt, at, notAfter) : null;
    }
}
