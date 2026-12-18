using System.Text.Json.Serialization;

using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record BackupView(
    [property: JsonPropertyName(Verbs.BackupNameField)] string Name,
    [property: JsonPropertyName(Verbs.RepositoryId)] string RepositoryId,
    [property: JsonPropertyName(Verbs.Schedule)] string Schedule,
    [property: JsonPropertyName(Verbs.Paused)] bool Paused)
{
    public static BackupView From(string name, AppConfig config) =>
        new(name, config.RepositoryId!, BackupOptions.FormatSchedule(config.Schedule), config.SchedulePaused);
}

internal sealed record NamedRun(
    [property: JsonPropertyName(Verbs.BackupField)] string Backup,
    [property: JsonPropertyName(Verbs.Run)] RunView? Run,
    [property: JsonPropertyName(Verbs.Error)] ErrorResult? Error);

[JsonSerializable(typeof(ResultDocument<BackupView>), TypeInfoPropertyName = "AddedBackup")]
[JsonSerializable(typeof(ResultDocument<BackupView[]>), TypeInfoPropertyName = "Backups")]
[JsonSerializable(typeof(ResultDocument<NamedRun[]>), TypeInfoPropertyName = "NamedRuns")]
internal sealed partial class CliJsonContext;
