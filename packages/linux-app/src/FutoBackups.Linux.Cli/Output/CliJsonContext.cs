using System.Text.Json.Serialization;

using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record ResultDocument<T>([property: JsonPropertyName(Verbs.Result)] T Result);

internal sealed record ErrorDocument([property: JsonPropertyName(Verbs.Error)] ErrorResult Error);

internal sealed record ErrorResult(
    [property: JsonPropertyName(Verbs.Code)] string Code,
    [property: JsonPropertyName(Verbs.Message)] string Message);

internal sealed record VersionResult([property: JsonPropertyName(Verbs.Version)] string Version);

[JsonSourceGenerationOptions(DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(ResultDocument<string[]>), TypeInfoPropertyName = "Help")]
[JsonSerializable(typeof(ResultDocument<VersionResult>), TypeInfoPropertyName = "Version")]
[JsonSerializable(typeof(ResultDocument<StatusResult>), TypeInfoPropertyName = "Status")]
[JsonSerializable(typeof(ResultDocument<DoctorResult>), TypeInfoPropertyName = "Doctor")]
[JsonSerializable(typeof(ErrorDocument))]
internal sealed partial class CliJsonContext : JsonSerializerContext;
