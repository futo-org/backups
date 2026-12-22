using System.Text.Json;

namespace FutoBackups.Core.SpeedTests;

internal static class SpeedTestLine
{
    internal static SpeedTestEvent? Parse(string line)
    {
        try
        {
            using var document = JsonDocument.Parse(line);
            return Read(document.RootElement) is { } read ? read with { Line = line } : null;
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    private static SpeedTestEvent? Read(JsonElement message) => message.GetProperty("type").GetString() switch
    {
        "started" => new SpeedTestEvent.Started(),
        "waiting" => new SpeedTestEvent.Waiting(Direction(message), OptionalInt(message, "position"), OptionalInt(message, "estimatedWaitSeconds")),
        "running" => new SpeedTestEvent.Running(Direction(message), Connections(message), BitsPerSecond(message), message.GetProperty("elapsedMs").GetInt32(), message.GetProperty("totalMs").GetInt32()),
        "stage" => new SpeedTestEvent.Measured(
            Direction(message),
            new SpeedTestStage(Connections(message), BitsPerSecond(message), message.GetProperty("capped").GetBoolean()),
            message.GetProperty("maxBitsPerSecond").GetInt64()),
        "result" => SpeedTestResult.From(message.GetProperty("result")) is { } result ? new SpeedTestEvent.Finished(result) : null,
        "error" => new SpeedTestEvent.Failed(Failure(message.GetProperty("reason").GetString()), OptionalInt(message, "retryAfterSeconds") is { } seconds ? TimeSpan.FromSeconds(seconds) : null),
        _ => null,
    };

    private static SpeedTestDirection Direction(JsonElement message) => message.GetProperty("direction").GetString() switch
    {
        "upload" => SpeedTestDirection.Upload,
        "download" => SpeedTestDirection.Download,
        _ => throw new FormatException(),
    };

    private static int Connections(JsonElement message) => message.GetProperty("connections").GetInt32();

    private static long BitsPerSecond(JsonElement message) => message.GetProperty("bitsPerSecond").GetInt64();

    private static int? OptionalInt(JsonElement message, string name) =>
        message.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetInt32() : null;

    private static SpeedTestFailure Failure(string? reason) => reason switch
    {
        "already_queued" => SpeedTestFailure.AlreadyQueued,
        "cooldown" => SpeedTestFailure.Cooldown,
        "queue_full" => SpeedTestFailure.QueueFull,
        "not_needed" => SpeedTestFailure.NotNeeded,
        "unavailable" => SpeedTestFailure.Unavailable,
        "not_allowed" => SpeedTestFailure.NotAllowed,
        "expired" => SpeedTestFailure.Expired,
        "network" => SpeedTestFailure.Network,
        _ => SpeedTestFailure.Stopped,
    };
}
