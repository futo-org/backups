using System.Globalization;
using System.Text.Json.Serialization;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.State;

[JsonConverter(typeof(JsonStringEnumConverter<RunKind>))]
public enum RunKind
{
    Backup,
    Restore,
}

public interface IListedRun
{
    string Title { get; }

    BackupStatus Result { get; }

    DateTimeOffset StartedAt { get; }

    TimeSpan? Duration { get; }

    string? Message { get; }
}

public sealed record CleanUpOutcome(
    [property: JsonPropertyName("status")] BackupStatus Status,
    [property: JsonPropertyName("startedAt")] DateTimeOffset StartedAt,
    [property: JsonPropertyName("finishedAt")] DateTimeOffset FinishedAt,
    [property: JsonPropertyName("message")] string? Message = null) : IListedRun
{
    [JsonIgnore] public BackupStatus Result => Status;

    [JsonIgnore] public TimeSpan? Duration => FinishedAt - StartedAt;

    [JsonIgnore]
    public string Title => Status switch
    {
        BackupStatus.Complete => Text.HistoryCleanUpComplete,
        BackupStatus.Cancelled => Text.HistoryCleanUpCancelled,
        _ => Text.HistoryCleanUpFailed,
    };
}

public sealed record RunEntry(
    [property: JsonPropertyName("kind")] RunKind Kind,
    [property: JsonPropertyName("status")] BackupStatus Status,
    [property: JsonPropertyName("startedAt")] DateTimeOffset StartedAt,
    [property: JsonPropertyName("finishedAt")] DateTimeOffset FinishedAt,
    [property: JsonPropertyName("message")] string? Message = null,
    [property: JsonPropertyName("supportLog")] string? SupportLog = null,
    [property: JsonPropertyName("supportCode")] string? SupportCode = null) : IListedRun
{
    [JsonPropertyName("snapshotCleanupWarning")] public string? SnapshotCleanupWarning { get; init; }

    [JsonPropertyName("filesResumed")] public int? FilesResumed { get; init; }

    [JsonPropertyName("bytesResumed")] public long? BytesResumed { get; init; }

    [JsonPropertyName("cleanUp")] public CleanUpOutcome? CleanUp { get; init; }

    [JsonIgnore] public TimeSpan Duration => FinishedAt - StartedAt;

    TimeSpan? IListedRun.Duration => Status == BackupStatus.Incomplete && Duration.TotalSeconds < 1 ? null : Duration;

    [JsonIgnore]
    public string? Note
    {
        get
        {
            var message = Message == CleanUp?.Message ? null : Message;
            return SnapshotCleanupWarning is null || message is null
                ? message ?? SnapshotCleanupWarning
                : string.Join('\n', message, SnapshotCleanupWarning);
        }
    }

    string? IListedRun.Message => Note;

    [JsonIgnore] public BackupStatus Result => Status == BackupStatus.Complete && !string.IsNullOrEmpty(Message) ? BackupStatus.Warn : Status;

    [JsonIgnore]
    public string Title => (Kind, Result) switch
    {
        (RunKind.Restore, BackupStatus.Complete) => Text.HistoryRestoreComplete,
        (RunKind.Restore, BackupStatus.Warn) => Text.HistoryRestoreCompleteWithWarnings,
        (RunKind.Restore, BackupStatus.Cancelled) => Text.ErrorRestoreCancelled,
        (RunKind.Restore, BackupStatus.Failed) => Text.RunRestoreFailed,
        (RunKind.Restore, _) => Text.RunRestoreStoppedEarly,
        (_, BackupStatus.Complete) => Text.RunBackupComplete,
        (_, BackupStatus.Warn) => Text.StatusBackedUpWithWarnings,
        (_, BackupStatus.Failed) => Text.RunBackupFailed,
        (_, BackupStatus.Incomplete) => Text.StatusBackupInterrupted,
        (_, BackupStatus.Skipped) => Text.RunBackupSkipped,
        _ => Text.StatusBackupCancelled,
    };

    public bool Matches(string query) => RunHistory.Matches(this, query);

    public static RunEntry FromBackup(RunRecord record, string? supportLog, string? supportCode) =>
        new(RunKind.Backup, record.Status, record.StartedAt, record.FinishedAt, record.Message, supportLog, supportCode)
        {
            CleanUp = record.CleanUp,
            SnapshotCleanupWarning = record.SnapshotCleanupWarning,
            FilesResumed = record.FilesResumed,
            BytesResumed = record.BytesResumed,
        };
}

public static class RunHistory
{
    public const int Limit = 200;

    public static IReadOnlyList<RunEntry> Adding(IReadOnlyList<RunEntry>? runs, RunEntry entry) =>
        new[] { entry }.Concat(runs ?? []).OrderByDescending(run => run.StartedAt).Take(Limit).ToList();

    public static IReadOnlyList<RunEntry> Filtered(IReadOnlyList<RunEntry>? runs, BackupStatus? status, string query)
    {
        var term = query.Trim();
        return (runs ?? []).Where(run => (status is null || run.Result == status) && Matches(run, term)).ToList();
    }

    public static IReadOnlyList<(IListedRun Run, RunEntry Entry)> FilteredActivity(IReadOnlyList<RunEntry>? runs, BackupStatus? status, string query)
    {
        var term = query.Trim();
        return (runs ?? [])
            .SelectMany<RunEntry, (IListedRun Run, RunEntry Entry)>(entry => entry.CleanUp is { } cleanUp ? [(cleanUp, entry), (entry, entry)] : [(entry, entry)])
            .Where(pair => (status is null || pair.Run.Result == status) && Matches(pair.Run, term))
            .OrderByDescending(pair => pair.Run.StartedAt)
            .ToList();
    }

    internal static bool Matches(IListedRun run, string query) =>
        query.Length == 0
        || run.Title.Contains(query, StringComparison.CurrentCultureIgnoreCase)
        || (run.Message?.Contains(query, StringComparison.CurrentCultureIgnoreCase) ?? false)
        || Format.Absolute(run.StartedAt).Contains(query, StringComparison.CurrentCultureIgnoreCase);

    public static DateTimeOffset? LastSuccessfulBackup(IReadOnlyList<RunEntry>? runs) =>
        (runs ?? []).FirstOrDefault(IsSuccessfulBackup)?.FinishedAt;

    public static DateTimeOffset? FinishOfBackupRunningAt(IReadOnlyList<RunEntry>? runs, DateTimeOffset time) =>
        (runs ?? []).FirstOrDefault(run => IsSuccessfulBackup(run) && run.StartedAt <= time && time <= run.FinishedAt)?.FinishedAt;

    private static bool IsSuccessfulBackup(RunEntry run) => run.Kind == RunKind.Backup && run.Status is BackupStatus.Complete or BackupStatus.Warn;

    public static string DurationText(TimeSpan duration) => duration.TotalSeconds < 60
        ? string.Format(CultureInfo.CurrentCulture, Text.RunSeconds, Math.Max(0, (int)duration.TotalSeconds))
        : duration.TotalHours >= 1 ? string.Format(CultureInfo.CurrentCulture, Text.RunHoursMinutes, (int)duration.TotalHours, duration.Minutes) : string.Format(CultureInfo.CurrentCulture, Text.RunMinutes, (int)duration.TotalMinutes);
}
