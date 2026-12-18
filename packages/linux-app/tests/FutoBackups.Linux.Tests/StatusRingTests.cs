using FutoBackups.Core.Engine;
using FutoBackups.Core.Status;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Tests;

public sealed class StatusRingTests
{
    private const int Diameter = 112;

    [Fact]
    public void TheModeFollowsProgressThenBusyThenTheStaticStatus()
    {
        Assert.Equal(RingMode.Progress, RingGeometry.ModeOf(hasProgress: true, showsBusyRing: false));
        Assert.Equal(RingMode.Busy, RingGeometry.ModeOf(hasProgress: false, showsBusyRing: true));
        Assert.Equal(RingMode.Static, RingGeometry.ModeOf(hasProgress: false, showsBusyRing: false));
    }

    [Fact]
    public void AStaticRingTakesTheStatusTintAndTheOthersTheAccent()
    {
        Assert.Equal("accent", RingGeometry.TintClass(RingMode.Static, StatusTint.Accent));
        Assert.Equal("success", RingGeometry.TintClass(RingMode.Static, StatusTint.Success));
        Assert.Equal("warning", RingGeometry.TintClass(RingMode.Static, StatusTint.Caution));
        Assert.Equal("error", RingGeometry.TintClass(RingMode.Static, StatusTint.Critical));
        Assert.Equal("dim-label", RingGeometry.TintClass(RingMode.Static, StatusTint.Neutral));
        Assert.All(Enum.GetValues<StatusTint>(), tint =>
        {
            Assert.Equal("accent", RingGeometry.TintClass(RingMode.Progress, tint));
            Assert.Equal("accent", RingGeometry.TintClass(RingMode.Busy, tint));
        });
    }

    [Fact]
    public void IconsSitOnTheSymbolicGrid()
    {
        Assert.Equal(48, RingGeometry.IconSize(Diameter, RingMode.Static));
        Assert.Equal(32, RingGeometry.IconSize(Diameter, RingMode.Busy));
        Assert.Equal(6.0 + (2.0 / 9), RingGeometry.Thickness(Diameter), 6);
        Assert.Equal(2, RingGeometry.Thickness(20));
    }

    [Fact]
    public void OnlyTheProgressAndBusyRingsDrawATrackAndOnlyALargeProgressRingShowsThePercentage()
    {
        Assert.False(RingGeometry.HasTrack(RingMode.Static));
        Assert.True(RingGeometry.HasTrack(RingMode.Progress));
        Assert.True(RingGeometry.HasTrack(RingMode.Busy));
        Assert.Equal(0.15, RingGeometry.TrackAlpha(highContrast: false));
        Assert.Equal(0.5, RingGeometry.TrackAlpha(highContrast: true));
        Assert.True(RingGeometry.ShowsPercent(RingMode.Progress, Diameter));
        Assert.False(RingGeometry.ShowsPercent(RingMode.Progress, 48));
        Assert.False(RingGeometry.ShowsPercent(RingMode.Busy, Diameter));
    }

    [Fact]
    public void AStaticRingIsAFullCircle()
    {
        var arc = RingGeometry.Arc(RingMode.Static, 0, 123_456, animating: false);

        Assert.Equal(RingGeometry.Top, arc.Start);
        Assert.Equal(2 * Math.PI, arc.End - arc.Start, 9);
    }

    [Fact]
    public void AProgressArcStartsAtTheTopAndAlwaysShowsASliver()
    {
        var empty = RingGeometry.Arc(RingMode.Progress, 0, 0, animating: false);
        var half = RingGeometry.Arc(RingMode.Progress, 0.5, 0, animating: false);
        var beyond = RingGeometry.Arc(RingMode.Progress, 1.4, 0, animating: false);

        Assert.Equal(RingGeometry.Top, empty.Start);
        Assert.Equal(2 * Math.PI * RingGeometry.SmallestSweep, empty.End - empty.Start, 9);
        Assert.Equal(Math.PI, half.End - half.Start, 9);
        Assert.Equal(2 * Math.PI, beyond.End - beyond.Start, 9);
    }

    [Fact]
    public void WithAnimationsOffTheBusyArcStaysStillAtTheTop()
    {
        foreach (var frame in new long[] { 0, 250_000, 777_000, 5_000_000 })
        {
            var arc = RingGeometry.Arc(RingMode.Busy, 0, frame, animating: false);

            Assert.Equal(RingGeometry.Top, arc.Start);
            Assert.Equal(2 * Math.PI * RingGeometry.BusyTurn, arc.End - arc.Start, 9);
        }
    }

    [Fact]
    public void AnAnimatedBusyArcTurnsOnceEveryPeriod()
    {
        var start = RingGeometry.Arc(RingMode.Busy, 0, 0, animating: true);
        var quarter = RingGeometry.Arc(RingMode.Busy, 0, (long)(RingGeometry.BusyPeriodSeconds * 1e6 / 4), animating: true);
        var lap = RingGeometry.Arc(RingMode.Busy, 0, (long)(RingGeometry.BusyPeriodSeconds * 1e6), animating: true);

        Assert.Equal(RingGeometry.Top, start.Start, 9);
        Assert.Equal(RingGeometry.Top + (Math.PI / 2), quarter.Start, 6);
        Assert.Equal(RingGeometry.Top, lap.Start, 6);
        Assert.Equal(2 * Math.PI * RingGeometry.BusyTurn, quarter.End - quarter.Start, 9);
    }

    [Fact]
    public void TheChartPlotsTheLastTwoMinutesUnderItsCeiling()
    {
        var speed = new UploadSpeed(1_000, 50_000, 50_000, 100_000, [new UploadSpeedPoint(UploadSpeed.HistorySeconds, 0), new UploadSpeedPoint(60, 50_000), new UploadSpeedPoint(0, 1_000_000)]);

        var points = ChartGeometry.Points(speed, 240, ChartGeometry.Height);

        Assert.Equal(3, points.Count);
        Assert.Equal(new ChartPoint(0, ChartGeometry.Height - 1), points[0]);
        Assert.Equal(120, points[1].X, 9);
        Assert.Equal(240, points[2].X, 9);
        Assert.Equal(1 + ((ChartGeometry.Height - 2) * (1 - (1_000_000 / speed.ChartCeiling))), points[2].Y, 9);
        Assert.InRange(points[1].Y, 1, ChartGeometry.Height - 1);
    }

    [Fact]
    public void TheChartDrawsNothingWithoutTwoPointsOrRoom()
    {
        var one = new UploadSpeed(History: [new UploadSpeedPoint(0, 10)]);
        var two = new UploadSpeed(History: [new UploadSpeedPoint(10, 10), new UploadSpeedPoint(0, 10)]);

        Assert.Empty(ChartGeometry.Points(null, 240, ChartGeometry.Height));
        Assert.Empty(ChartGeometry.Points(one, 240, ChartGeometry.Height));
        Assert.Empty(ChartGeometry.Points(two, 0, ChartGeometry.Height));
        Assert.Equal(2, ChartGeometry.Points(two, 240, ChartGeometry.Height).Count);
    }
}
