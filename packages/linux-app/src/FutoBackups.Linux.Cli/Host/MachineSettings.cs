using System.Text.Json;
using System.Text.Json.Serialization;

using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record MachineSettings(
    int Version,
    [property: JsonPropertyName("serverURL")] Uri ServerUrl,
    string Host,
    string? AccountId,
    DateTimeOffset? RecoveryKeyConfirmedAt,
    DateTimeOffset? TelemetryConsentedAt,
    Throttle Throttle,
    int? UploadConnections,
    int? ReadConcurrency)
{
    private const int CurrentVersion = 1;

    public static MachineSettings From(AppConfig config) => new(CurrentVersion, config.ServerUrl, config.Host,
        config.AccountId, config.RecoveryKeyConfirmedAt, config.TelemetryConsentedAt, config.Throttle,
        config.UploadConnections, config.ReadConcurrency);

    public AppConfig Overlay(AppConfig config) => config with
    {
        ServerUrl = ServerUrl,
        Host = Host,
        AccountId = AccountId,
        RecoveryKeyConfirmedAt = RecoveryKeyConfirmedAt,
        TelemetryConsentedAt = TelemetryConsentedAt,
        Throttle = Throttle,
        UploadConnections = UploadConnections,
        ReadConcurrency = ReadConcurrency,
    };

    public static MachineSettings Load(Profile profile)
    {
        var settings = JsonSerializer.Deserialize(File.ReadAllText(profile.MachineFile), MachineJson.Default.MachineSettings);
        if (settings is not
            {
                Version: CurrentVersion, ServerUrl: not null, Host: not null, Throttle: not null,
                RecoveryKeyConfirmedAt: not null, TelemetryConsentedAt: not null
            } || string.IsNullOrWhiteSpace(settings.AccountId)
            || !BackupOptions.ValidDevice(settings.Host) || !BackupOptions.ValidServer(settings.ServerUrl)) throw new InvalidDataException();

        return settings;
    }

    public Task SaveAsync(Profile profile) =>
        OwnerOnlyFile.WriteAsync(profile.MachineFile, JsonSerializer.Serialize(this, MachineJson.Default.MachineSettings));
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, WriteIndented = true)]
[JsonSerializable(typeof(MachineSettings))]
internal sealed partial class MachineJson : JsonSerializerContext;
