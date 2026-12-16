namespace FutoBackups.Core.State;

public sealed record ScheduleEntry(string Cron, string Timezone);

public sealed record ScheduleReport(IReadOnlyList<ScheduleEntry> Schedules, bool Paused, int GraceSeconds)
{
    public const int MaximumGraceSeconds = 30 * 86_400;

    public static ScheduleReport? For(AppConfig config, TimeZoneInfo zone)
    {
        if (IanaId(zone) is not { } timezone) return null;
        IReadOnlyList<ScheduleEntry> schedules = config.Schedule.CronEquivalent is { } cron ? [new ScheduleEntry(cron, timezone)] : [];
        return new ScheduleReport(schedules, config.SchedulePaused, HeldBackSeconds(config.BackupConditions));
    }

    public bool Equals(ScheduleReport? other) =>
        other is not null && Schedules.SequenceEqual(other.Schedules) && Paused == other.Paused && GraceSeconds == other.GraceSeconds;

    public override int GetHashCode() => HashCode.Combine(Schedules.Count, Paused, GraceSeconds);

    private static string? IanaId(TimeZoneInfo zone) =>
        zone.HasIanaId ? zone.Id : TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, out var iana) ? iana : null;

    private static int HeldBackSeconds(BackupConditions conditions) =>
        conditions.Required.Count == 0 ? 0 : Math.Clamp(conditions.RunAnywayAfterDays ?? 30, 0, MaximumGraceSeconds / 86_400) * 86_400;
}
