using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.SpeedTests;

public static class SpeedTestText
{
    private const int LongWaitSeconds = 60;
    private const int WaitStepSeconds = 5;

    public static string Speed(SpeedTestStage stage, long maxBitsPerSecond) => stage.Capped ? Format.AtLeastSpeed(maxBitsPerSecond) : Format.Speed(stage.BitsPerSecond);

    public static string? Headline(SpeedTestMeasurement? measurement) =>
        measurement?.Fastest is { } fastest ? Speed(fastest, measurement.MaxBitsPerSecond) : null;

    public static string? Latency(SpeedTestResult result) => (result.Upload.LatencyMs is null ? result.Download : result.Upload) switch
    {
        { LatencyMs: { } latency, JitterMs: { } jitter } => Sentence(Text.SpeedTestLatencyAndJitter, Format.Milliseconds(latency), Format.Milliseconds(jitter)),
        { LatencyMs: { } latency } => Sentence(Text.SpeedTestLatency, Format.Milliseconds(latency)),
        _ => null,
    };

    public static string? LoadedLatency(SpeedTestResult result) => (result.Upload.LoadedLatencyMs, result.Download?.LoadedLatencyMs) switch
    {
        ({ } uploading, { } downloading) => Sentence(Text.SpeedTestLatencyWhileUploadingAndDownloading, Format.Milliseconds(uploading), Format.Milliseconds(downloading)),
        ({ } uploading, null) => Sentence(Text.SpeedTestLatencyWhileUploading, Format.Milliseconds(uploading)),
        (null, { } downloading) => Sentence(Text.SpeedTestLatencyWhileDownloading, Format.Milliseconds(downloading)),
        _ => null,
    };

    public static string Summary(SpeedTestResult result)
    {
        var speeds = Sentence(Text.SpeedTestImageAlt, Headline(result.Upload) ?? Text.SpeedTestNotMeasured, Headline(result.Download) ?? Text.SpeedTestNotMeasured);
        return string.Join(". ", new[] { speeds, Latency(result), LoadedLatency(result) }.OfType<string>());
    }

    public static string Waiting(SpeedTestDirection direction) => direction == SpeedTestDirection.Upload ? Text.SpeedTestWaitingUpload : Text.SpeedTestWaitingDownload;

    public static string Testing(SpeedTestDirection direction) => direction == SpeedTestDirection.Upload ? Text.SpeedTestTestingUpload : Text.SpeedTestTestingDownload;

    public static string Queue(int? position, int? estimatedWaitSeconds)
    {
        var place = position switch
        {
            null => null,
            <= 1 => Text.SpeedTestQueueNext,
            _ => Sentence(Text.SpeedTestQueuePosition, position),
        };
        return string.Join(' ', new[] { place, estimatedWaitSeconds is > 0 ? Wait(estimatedWaitSeconds.Value) : null }.OfType<string>());
    }

    public static string Live(long bitsPerSecond, int connections) => With(Format.Speed(bitsPerSecond), connections);

    public static string Measured(SpeedTestStage stage, long maxBitsPerSecond) => With(Speed(stage, maxBitsPerSecond), stage.Connections);

    public static string Failure(SpeedTestFailure failure, TimeSpan? retryAfter = null) => failure switch
    {
        SpeedTestFailure.AlreadyQueued or SpeedTestFailure.ManualTestStarted => Text.SpeedTestAlreadyQueued,
        SpeedTestFailure.Cooldown when retryAfter is { } wait => Sentence(Text.SpeedTestCooldown, Math.Max(1, (int)Math.Ceiling(wait.TotalSeconds))),
        SpeedTestFailure.Cooldown => Text.SpeedTestDailyLimit,
        SpeedTestFailure.QueueFull => Text.SpeedTestQueueFull,
        SpeedTestFailure.NotNeeded => Text.SpeedTestNotNeeded,
        SpeedTestFailure.Unavailable => Text.SpeedTestUnavailable,
        SpeedTestFailure.NotAllowed => Text.SpeedTestNotAllowed,
        SpeedTestFailure.Expired => Text.SpeedTestExpired,
        SpeedTestFailure.Network => Text.SpeedTestNetwork,
        SpeedTestFailure.UpdateNeeded => Text.SpeedTestUpdateNeeded,
        SpeedTestFailure.Interrupted => Text.SpeedTestInterrupted,
        SpeedTestFailure.BackupStarted => Text.SpeedTestBackupStarted,
        SpeedTestFailure.RestoreStarted => Text.SpeedTestRestoreStarted,
        _ => Text.SpeedTestStopped,
    };

    private static string With(string speed, int connections) => connections == 1
        ? Sentence(Text.SpeedTestLiveOneConnection, speed)
        : Sentence(Text.SpeedTestLive, speed, connections);

    private static string Wait(int seconds)
    {
        if (seconds < LongWaitSeconds) return Sentence(Text.SpeedTestWaitSeconds, (seconds + WaitStepSeconds - 1) / WaitStepSeconds * WaitStepSeconds);
        var minutes = (int)Math.Round(seconds / 60.0, MidpointRounding.AwayFromZero);
        return minutes == 1 ? Text.SpeedTestWaitOneMinute : Sentence(Text.SpeedTestWaitMinutes, minutes);
    }

    private static string Sentence(string format, params object?[] values) => string.Format(CultureInfo.CurrentCulture, format, values);
}
