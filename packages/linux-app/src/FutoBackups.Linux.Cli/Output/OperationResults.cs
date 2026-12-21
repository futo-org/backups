using System.Text.Json.Serialization;

using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record ProgressEvent(
    [property: JsonPropertyName(Verbs.Event)] string Event,
    [property: JsonPropertyName(Verbs.Phase)] string Phase,
    [property: JsonPropertyName(Verbs.Percent)] double? Percent,
    [property: JsonPropertyName(Verbs.BackupField)] string? Backup = null);

internal sealed record RunView(
    [property: JsonPropertyName(Verbs.Kind)] string Kind,
    [property: JsonPropertyName(Verbs.Status)] string Status,
    [property: JsonPropertyName(Verbs.StartedAt)] DateTimeOffset StartedAt,
    [property: JsonPropertyName(Verbs.FinishedAt)] DateTimeOffset FinishedAt,
    [property: JsonPropertyName(Verbs.Message)] string? Message,
    [property: JsonPropertyName(Verbs.Restored)] string[]? Restored,
    [property: JsonPropertyName(Verbs.StoppedEarly)] bool? StoppedEarly,
    [property: JsonPropertyName(Verbs.BackupField)] string? Backup = null,
    [property: JsonPropertyName(Verbs.ReadMode)] BackupReadMode? ReadMode = null)
{
    public static string StatusCode(BackupStatus status) => status switch
    {
        BackupStatus.Complete => Verbs.Complete,
        BackupStatus.Warn => Verbs.Warn,
        BackupStatus.Cancelled => Verbs.Cancelled,
        BackupStatus.Incomplete => Verbs.Incomplete,
        BackupStatus.Skipped => Verbs.Skipped,
        _ => Verbs.Failed,
    };

    public static RunView Last(RunRecord run) =>
        new(Verbs.BackupField, StatusCode(RunEntry.FromBackup(run, null, null).Result), run.StartedAt, run.FinishedAt, null, null, null, ReadMode: run.ReadMode);

    public static RunView From(RunEntry run, string[]? restored = null, bool? stoppedEarly = null, string? name = null) =>
        new(run.Kind == RunKind.Backup ? Verbs.BackupField : Verbs.Restore, StatusCode(run.Result), run.StartedAt, run.FinishedAt, run.Message, restored, stoppedEarly, name, run.ReadMode);
}

internal sealed record SnapshotView(
    [property: JsonPropertyName(Verbs.Id)] string Id,
    [property: JsonPropertyName(Verbs.Time)] DateTimeOffset Time,
    [property: JsonPropertyName(Verbs.Host)] string Host,
    [property: JsonPropertyName(Verbs.Paths)] string[] Paths,
    [property: JsonPropertyName(Verbs.Bytes)] long? Bytes);

internal sealed record EntryView(
    [property: JsonPropertyName(Verbs.PathField)] string Path,
    [property: JsonPropertyName(Verbs.Kind)] string Kind,
    [property: JsonPropertyName(Verbs.Bytes)] long? Bytes,
    [property: JsonPropertyName(Verbs.Modified)] DateTimeOffset? Modified);

internal sealed record ScheduleView(
    [property: JsonPropertyName(Verbs.Schedule)] string Schedule,
    [property: JsonPropertyName(Verbs.Paused)] bool Paused);

internal sealed record RetentionView(
    [property: JsonPropertyName(Verbs.Preset)] string Preset,
    [property: JsonPropertyName(Verbs.Summary)] string Summary,
    [property: JsonPropertyName(Verbs.WriteOnce)] bool WriteOnce);

internal sealed record SettingsView(
    [property: JsonPropertyName(Verbs.BytesPerSecond)] long BytesPerSecond,
    [property: JsonPropertyName(Verbs.QuietHoursField)] string QuietHours,
    [property: JsonPropertyName(Verbs.UploadConnectionsField)] int? UploadConnections,
    [property: JsonPropertyName(Verbs.ReadConcurrencyField)] int? ReadConcurrency,
    [property: JsonPropertyName(Verbs.DiskSnapshotsField)] bool DiskSnapshots);

internal sealed record SupportView(
    [property: JsonPropertyName(Verbs.RunsRemaining)] int RunsRemaining,
    [property: JsonPropertyName(Verbs.ShareField)] bool ShareWithFuto,
    [property: JsonPropertyName(Verbs.IncludePathsField)] bool IncludePaths);

[JsonSerializable(typeof(ProgressEvent))]
[JsonSerializable(typeof(ResultDocument<RunView>), TypeInfoPropertyName = "Run")]
[JsonSerializable(typeof(ResultDocument<RunView[]>), TypeInfoPropertyName = "History")]
[JsonSerializable(typeof(ResultDocument<SnapshotView[]>), TypeInfoPropertyName = "Snapshots")]
[JsonSerializable(typeof(ResultDocument<EntryView[]>), TypeInfoPropertyName = "Entries")]
[JsonSerializable(typeof(ResultDocument<ScheduleView>), TypeInfoPropertyName = "Schedule")]
[JsonSerializable(typeof(ResultDocument<RetentionView>), TypeInfoPropertyName = "Retention")]
[JsonSerializable(typeof(ResultDocument<SettingsView>), TypeInfoPropertyName = "Settings")]
[JsonSerializable(typeof(ResultDocument<SupportView>), TypeInfoPropertyName = "Support")]
[JsonSerializable(typeof(ResultDocument<bool>), TypeInfoPropertyName = "Verified")]
internal sealed partial class CliJsonContext;
