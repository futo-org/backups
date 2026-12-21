using System.Text.Json.Serialization;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record BackupView(
    [property: JsonPropertyName(Verbs.BackupNameField)] string Name,
    [property: JsonPropertyName(Verbs.RepositoryId)] string RepositoryId,
    [property: JsonPropertyName(Verbs.Schedule)] string Schedule,
    [property: JsonPropertyName(Verbs.Paused)] bool Paused,
    [property: JsonPropertyName(Verbs.LastRun)] RunView? LastRun = null,
    [property: JsonPropertyName(Verbs.StoredBytes)] long? StoredBytes = null,
    [property: JsonPropertyName(Verbs.Estimated)] bool? Estimated = null,
    [property: JsonPropertyName(Verbs.SnapshotCount)] int? SnapshotCount = null)
{
    public static BackupView From(AppModelInstance instance)
    {
        var model = instance.Model;
        return From(instance.Name, instance.Config) with
        {
            LastRun = instance.Config.LastRun is { } last ? RunView.Last(last) : null,
            StoredBytes = model.RepositorySize,
            Estimated = model.RepositorySize is null ? null : model.RepositorySizeEstimated,
            SnapshotCount = model.SnapshotsLoad == SnapshotsLoad.Loaded ? model.Snapshots.Count : null,
        };
    }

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
