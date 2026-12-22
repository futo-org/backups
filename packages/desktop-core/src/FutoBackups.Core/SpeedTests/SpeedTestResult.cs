using System.Text.Json;

using FutoBackups.YuccaApi;

namespace FutoBackups.Core.SpeedTests;

public enum SpeedTestDirection
{
    Upload,
    Download,
}

public enum SpeedTestTrigger
{
    Manual,
    Automatic,
}

public sealed record SpeedTestStage(int Connections, long BitsPerSecond, bool Capped = false);

public sealed record SpeedTestMeasurement(long MaxBitsPerSecond, IReadOnlyList<SpeedTestStage> Stages, double? LatencyMs = null, double? JitterMs = null, double? LoadedLatencyMs = null)
{
    public SpeedTestStage? Fastest => Stages.MaxBy(stage => stage.BitsPerSecond);
}

public sealed record SpeedTestResult(
    Guid Id,
    DateTimeOffset CreatedAt,
    SpeedTestTrigger Trigger,
    int Connections,
    SpeedTestMeasurement Upload,
    SpeedTestMeasurement? Download,
    string? ConnectionId,
    string Json)
{
    public bool CanShare => Trigger == SpeedTestTrigger.Manual && Upload.Stages.Count > 0 && Download is { Stages.Count: > 0 };

    public static SpeedTestResult From(SpeedTestResultDto result) => From(result, SpeedTestJson.Write(result));

    internal static SpeedTestResult? From(JsonElement result) =>
        SpeedTestJson.Read(result) is { Upload: not null } read ? From(read, result.GetRawText()) : null;

    private static SpeedTestResult From(SpeedTestResultDto result, string json) => new(
        result.Id,
        result.CreatedAt,
        result.Trigger == "automatic" ? SpeedTestTrigger.Automatic : SpeedTestTrigger.Manual,
        (int)result.Connections,
        Measurement(result.Upload),
        result.Download is { } download ? Measurement(download) : null,
        result.ConnectionId?.ToString(),
        json);

    private static SpeedTestMeasurement Measurement(SpeedTestMeasurementDto measured) =>
        new(
        measured.MaxBitsPerSecond,
        [.. measured.Stages.Select(stage => new SpeedTestStage((int)stage.Connections, stage.BitsPerSecond, stage.Capped))],
        measured.RttMs,
        measured.JitterMs,
        measured.LoadedRttMs);
}
