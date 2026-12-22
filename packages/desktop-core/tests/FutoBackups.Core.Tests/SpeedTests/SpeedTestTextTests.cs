using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.Tests.SpeedTests;

public sealed class SpeedTestTextTests
{
    [Theory]
    [InlineData(0, "0.0 Mbps")]
    [InlineData(7_400_000, "7.4 Mbps")]
    [InlineData(9_940_000, "9.9 Mbps")]
    [InlineData(9_960_000, "10 Mbps")]
    [InlineData(94_400_000, "94 Mbps")]
    [InlineData(731_000_000, "731 Mbps")]
    [InlineData(999_400_000, "999 Mbps")]
    [InlineData(999_600_000, "1.0 Gbps")]
    [InlineData(1_000_000_000, "1.0 Gbps")]
    [InlineData(2_350_000_000, "2.4 Gbps")]
    [InlineData(9_960_000_000, "10 Gbps")]
    [InlineData(12_300_000_000, "12 Gbps")]
    public void SpeedsUseMbpsBelowAGigabitAndOneDecimalBelowTen(long bitsPerSecond, string expected) => Assert.Equal(expected, Format.Speed(bitsPerSecond));

    [Theory]
    [InlineData(10_000_000_000, "10+ Gbps")]
    [InlineData(1_000_000_000, "1+ Gbps")]
    [InlineData(2_500_000_000, "2.5+ Gbps")]
    [InlineData(100_000_000, "100+ Mbps")]
    public void ACappedSpeedShowsItsLimitWithAPlus(long limit, string expected) =>
        Assert.Equal(expected, SpeedTestText.Speed(new SpeedTestStage(16, limit * 96 / 100, true), limit));

    [Fact]
    public void TheHeadlineIsTheFastestStage() =>
        Assert.Equal("412 Mbps", SpeedTestText.Headline(new SpeedTestMeasurement(10_000_000_000, [new(4, 94_000_000), new(16, 412_000_000), new(32, 390_000_000)])));

    [Theory]
    [InlineData(23.4, 1.44, 50.0, 9.0, "Latency 23 ms, jitter 1.4 ms")]
    [InlineData(9.96, 0.0, null, null, "Latency 10 ms, jitter 0.0 ms")]
    [InlineData(612.0, null, null, null, "Latency 612 ms")]
    [InlineData(null, null, 50.0, 9.0, "Latency 50 ms, jitter 9.0 ms")]
    [InlineData(null, null, null, null, null)]
    public void TheLatencyComesFromTheUploadUnlessItHasNone(double? upload, double? uploadJitter, double? download, double? downloadJitter, string? expected) =>
        Assert.Equal(expected, SpeedTestText.Latency(Result(new(1, [], upload, uploadJitter), new(1, [], download, downloadJitter))));

    [Theory]
    [InlineData(85.2, 9.96, "Latency 85 ms while uploading, 10 ms while downloading")]
    [InlineData(612.4, null, "Latency 612 ms while uploading")]
    [InlineData(null, 4.04, "Latency 4.0 ms while downloading")]
    [InlineData(null, null, null)]
    public void TheLatencyUnderLoadNamesEachDirectionThatHasOne(double? upload, double? download, string? expected) =>
        Assert.Equal(expected, SpeedTestText.LoadedLatency(Result(new(1, [], LoadedLatencyMs: upload), new(1, [], LoadedLatencyMs: download))));

    [Fact]
    public void AResultWithoutADownloadCanHaveNoLatency() => Assert.Null(SpeedTestText.Latency(Result(new(1, []), null)) ?? SpeedTestText.LoadedLatency(Result(new(1, []), null)));

    [Theory]
    [InlineData(1, null, "You are next in line.")]
    [InlineData(3, 70, "You are number 3 in line. The wait is about 1 minute.")]
    [InlineData(2, 12, "You are number 2 in line. The wait is about 15 seconds.")]
    [InlineData(9, 290, "You are number 9 in line. The wait is about 5 minutes.")]
    [InlineData(null, 0, "")]
    public void TheQueueShowsThePlaceAndARoundedWait(int? position, int? seconds, string expected) => Assert.Equal(expected, SpeedTestText.Queue(position, seconds));

    [Fact]
    public void ACooldownWithoutATimeIsTheDailyLimit()
    {
        Assert.Equal("You tested your speed a moment ago. Try again in 42 seconds.", SpeedTestText.Failure(SpeedTestFailure.Cooldown, TimeSpan.FromSeconds(41.2)));
        Assert.Equal("You reached the limit for speed tests in one day. Try again tomorrow.", SpeedTestText.Failure(SpeedTestFailure.Cooldown));
    }

    [Fact]
    public void EveryFailureHasAMessage() =>
        Assert.All(Enum.GetValues<SpeedTestFailure>(), failure => Assert.NotEmpty(SpeedTestText.Failure(failure)));

    private static SpeedTestResult Result(SpeedTestMeasurement upload, SpeedTestMeasurement? download) =>
        new(Guid.NewGuid(), DateTimeOffset.UnixEpoch, SpeedTestTrigger.Manual, 16, upload, download, null, "{}");
}
