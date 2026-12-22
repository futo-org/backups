using System.Text.Json;
using System.Text.Json.Serialization;

using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record ResultDocument<T>([property: JsonPropertyName(Verbs.Result)] T Result);

internal sealed record ErrorDocument([property: JsonPropertyName(Verbs.Error)] ErrorResult Error);

internal sealed record ErrorResult(
    [property: JsonPropertyName(Verbs.Code)] string Code,
    [property: JsonPropertyName(Verbs.Message)] string Message);

internal sealed record LoginEvent(
    [property: JsonPropertyName(Verbs.Event)] string Event,
    [property: JsonPropertyName(Verbs.Url)] Uri Url,
    [property: JsonPropertyName(Verbs.Code)] string Code);

internal sealed record AccountResult(
    [property: JsonPropertyName(Verbs.SignedIn)] bool SignedIn,
    [property: JsonPropertyName(Verbs.SetUp)] bool SetUp,
    [property: JsonPropertyName(Verbs.BackupField)] string? Backup,
    [property: JsonPropertyName(Verbs.Ignored)] string[]? Ignored = null,
    [property: JsonPropertyName(Verbs.Backups)] string[]? Backups = null);

internal sealed record VersionResult([property: JsonPropertyName(Verbs.Version)] string Version);

[JsonSourceGenerationOptions(DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(ResultDocument<string[]>), TypeInfoPropertyName = "Lines")]
[JsonSerializable(typeof(ResultDocument<VersionResult>), TypeInfoPropertyName = "Version")]
[JsonSerializable(typeof(ResultDocument<StatusResult>), TypeInfoPropertyName = "Status")]
[JsonSerializable(typeof(ResultDocument<DoctorResult>), TypeInfoPropertyName = "Doctor")]
[JsonSerializable(typeof(ResultDocument<JsonElement>), TypeInfoPropertyName = "SpeedTest")]
[JsonSerializable(typeof(LoginEvent))]
[JsonSerializable(typeof(ResultDocument<AccountResult>), TypeInfoPropertyName = "Account")]
[JsonSerializable(typeof(ErrorDocument))]
internal sealed partial class CliJsonContext : JsonSerializerContext;
