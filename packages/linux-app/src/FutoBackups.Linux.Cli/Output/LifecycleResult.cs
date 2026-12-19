using System.Text.Json.Serialization;

using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record LifecycleResult(
    [property: JsonPropertyName(Verbs.BackupField)] string? Backup,
    [property: JsonPropertyName(Verbs.RemoteKept)] bool? RemoteKept = null,
    [property: JsonPropertyName(Verbs.Linked)] bool? Linked = null,
    [property: JsonPropertyName(Verbs.Remaining)] string[]? Remaining = null);

internal sealed record DeletionEvent(
    [property: JsonPropertyName(Verbs.Event)] string Event,
    [property: JsonPropertyName(Verbs.BackupField)] string Backup,
    [property: JsonPropertyName(Verbs.Url)] Uri Url);

[JsonSerializable(typeof(DeletionEvent))]
[JsonSerializable(typeof(ResultDocument<LifecycleResult>), TypeInfoPropertyName = "Lifecycle")]
internal sealed partial class CliJsonContext;
