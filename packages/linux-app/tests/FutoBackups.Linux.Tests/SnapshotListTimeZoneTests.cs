using FutoBackups.Core.Util;

namespace FutoBackups.Linux.Tests;

[CollectionDefinition(nameof(LocalTimeZone), DisableParallelization = true)]
public sealed class LocalTimeZone;

[Collection(nameof(LocalTimeZone))]
public sealed class SnapshotListTimeZoneTests : IDisposable
{
    private readonly string? originalZone = Environment.GetEnvironmentVariable("TZ");

    public void Dispose() => UseZone(originalZone);

    private static void UseZone(string? zone)
    {
        Environment.SetEnvironmentVariable("TZ", zone);
        TimeZoneInfo.ClearCachedData();
    }

    [Fact]
    public void RowsThatStayInTheirDayShowTheirTimeInTheZoneTheSystemChangesTo()
    {
        UseZone("Europe/London");
        var snapshots = Enumerable.Range(0, 5).Select(index => SnapshotListTests.Snapshot(new DateTimeOffset(2026, 12, 10 - index, 18, 0, 0, TimeSpan.Zero), $"s{index}")).ToList();
        var (list, days) = SnapshotListTests.List();
        list.Show(SnapshotListTests.Days(snapshots, canRestore: true));
        var groups = days.Keys.ToList();

        UseZone("America/New_York");
        list.Show(SnapshotListTests.Days(snapshots, canRestore: true));

        Assert.Equal(snapshots.Count, list.RowsCreated);
        Assert.Equal(snapshots.Count, list.RowsChanged);
        Assert.Equal(groups.Count, days.Keys.Count);
        Assert.All(groups.Zip(days.Keys), pair => Assert.Same(pair.First, pair.Second));
        var newYorkText = Format.Time(new DateTimeOffset(2026, 12, 10, 13, 0, 0, TimeSpan.FromHours(-5)));
        Assert.All(list.Rows, row => Assert.Equal(newYorkText, row.Item!.TimeText));
    }
}
