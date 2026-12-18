using System.Text.Json.Serialization;

using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

[JsonConverter(typeof(JsonStringEnumConverter<ServiceState>))]
internal enum ServiceState
{
    [JsonStringEnumMemberName(Verbs.Unknown)] Unknown,
    [JsonStringEnumMemberName(Verbs.Active)] Active,
    [JsonStringEnumMemberName(Verbs.Inactive)] Inactive,
}

[JsonConverter(typeof(JsonStringEnumConverter<HelperState>))]
internal enum HelperState
{
    [JsonStringEnumMemberName(Verbs.Unknown)] Unknown,
    [JsonStringEnumMemberName(Verbs.Missing)] Missing,
    [JsonStringEnumMemberName(Verbs.Ready)] Ready,
    [JsonStringEnumMemberName(Verbs.TooOld)] TooOld,
}

internal sealed record HelperStatus(
    [property: JsonPropertyName(Verbs.Status)] HelperState Status,
    [property: JsonPropertyName(Verbs.Version)] string? Version = null,
    [property: JsonPropertyName(Verbs.Protocol)] uint? Protocol = null);

internal sealed record StatusResult(
    [property: JsonPropertyName(Verbs.SetUp)] bool SetUp,
    [property: JsonPropertyName(Verbs.Service)] ServiceState Service,
    [property: JsonPropertyName(Verbs.Helper)] HelperStatus Helper,
    [property: JsonPropertyName(Verbs.Hint)] string? Hint,
    [property: JsonPropertyName(Verbs.Backups)] BackupStatusView[]? Backups = null);

internal sealed record CheckResult(
    [property: JsonPropertyName(Verbs.Id)] string Id,
    [property: JsonPropertyName(Verbs.Status)] string Status,
    [property: JsonPropertyName(Verbs.Message)] string Message);

internal sealed record DoctorResult([property: JsonPropertyName(Verbs.Checks)] CheckResult[] Checks);
