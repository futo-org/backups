using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

public sealed class SnapshotListTests
{
    private static readonly DateTimeOffset Newest = new(new DateTime(2026, 12, 15, 23, 0, 0, DateTimeKind.Local));

    [Fact]
    public void ACanRestoreFlipOnFifteenHundredSnapshotsUpdatesEveryRowInPlace()
    {
        var snapshots = Snapshots(1500);
        var (list, days) = List();
        list.Show(Days(snapshots, canRestore: true));
        var before = list.Rows.ToHashSet();

        list.Show(Days(snapshots, canRestore: false));

        Assert.Equal(1500, list.RowsCreated);
        Assert.Equal(1500, list.RowsChanged);
        Assert.True(before.SetEquals(list.Rows));
        Assert.All(list.Rows, row => Assert.False(row.Item!.CanRestore));
        Assert.All(list.Rows, row => Assert.Equal(2, row.Shows));
        Assert.Equal(snapshots.Select(snapshot => snapshot.Time.ToLocalTime().Date).Distinct().Count(), days.Keys.Count);
    }

    [Fact]
    public void ShowingTheSameSnapshotsAgainTouchesNoRow()
    {
        var snapshots = Snapshots(48);
        var (list, _) = List();
        list.Show(Days(snapshots, canRestore: true));

        list.Show(Days(snapshots, canRestore: true));

        Assert.Equal(48, list.RowsCreated);
        Assert.Equal(0, list.RowsChanged);
    }

    [Fact]
    public void ANewSnapshotAddsOneRowAtTheTopOfItsDay()
    {
        var snapshots = Snapshots(30);
        var (list, days) = List();
        list.Show(Days(snapshots, canRestore: true));
        var newest = Snapshot(Newest.AddMinutes(30), "new");

        list.Show(Days([newest, .. snapshots], canRestore: true));

        Assert.Equal(31, list.RowsCreated);
        Assert.Equal("new", days.Keys[0].Rows.Names[0]);
    }

    [Fact]
    public void RowsOfADayThatIsNoLongerKeptAreDisposed()
    {
        var snapshots = Snapshots(72);
        var (list, days) = List();
        list.Show(Days(snapshots, canRestore: true));
        var oldest = list.Rows.Where(row => row.Item!.Snapshot.Time < Newest.AddHours(-47)).ToList();

        list.Show(Days(snapshots.Take(48).ToList(), canRestore: true));

        Assert.Equal(2, days.Keys.Count);
        Assert.Equal(48, list.Rows.Count);
        Assert.All(oldest, row => Assert.True(row.Disposed));
        Assert.All(list.Rows, row => Assert.False(row.Disposed));
    }

    [Fact]
    public void ADayThatIsRelabelledAtMidnightKeepsItsGroupAndRows()
    {
        var snapshots = Snapshots(24);
        var (list, days) = List();
        list.Show(Days(snapshots, canRestore: true, title: "Today"));
        var group = days.Keys[0];

        list.Show(Days(snapshots, canRestore: true, title: "Yesterday"));

        Assert.Same(group, days.Keys[0]);
        Assert.Equal("Yesterday", group.Title);
        Assert.Equal(24, list.RowsCreated);
    }

    internal static (SnapshotList<Day, Row> List, Groups Days) List()
    {
        var days = new Groups();
        return (new SnapshotList<Day, Row>(days, _ => new Day(), _ => new Row()), days);
    }

    private static List<Snapshot> Snapshots(int count) =>
        [.. Enumerable.Range(0, count).Select(index => Snapshot(Newest.AddHours(-index), $"s{index}"))];

    internal static Snapshot Snapshot(DateTimeOffset time, string id) =>
        new(id, id[..Math.Min(8, id.Length)], time, ["/home/sam/Documents"], "laptop", [], 100, 1_000, 10);

    internal static List<SnapshotDay> Days(IReadOnlyList<Snapshot> snapshots, bool canRestore, string? title = null) =>
        [.. snapshots
            .GroupBy(snapshot => snapshot.Time.ToLocalTime().Date)
            .Select(day => new SnapshotDay(title ?? day.Key.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture), [.. day.Select((snapshot, index) => new SnapshotItem(snapshot, snapshot == snapshots[0], index == 0, null, canRestore))]))];

    internal sealed class Row : ISnapshotRowView
    {
        public SnapshotItem? Item { get; private set; }

        public int Shows { get; private set; }

        public bool Disposed { get; private set; }

        public bool Show(SnapshotItem item)
        {
            if (Item == item) return false;
            Item = item;
            Shows++;
            return true;
        }

        public void Dispose() => Disposed = true;
    }

    internal sealed class Day : ISnapshotDayView<Row>
    {
        public string Title { get; private set; } = string.Empty;

        public RowList<Row> Rows { get; } = new(row => row.Item!.Snapshot.Id);

        IRowList<Row> ISnapshotDayView<Row>.Rows => Rows;

        public void Show(SnapshotDay day) => Title = day.Title;
    }

    internal sealed class Groups() : RowList<Day>(day => day.Title);

    internal class RowList<T>(Func<T, string> key) : IRowList<T>
        where T : class
    {
        private readonly List<T> items = [];

        public IReadOnlyList<T> Keys => items;

        public IReadOnlyList<string> Names => [.. items.Select(key)];

        public int IndexOf(T row) => items.IndexOf(row);

        public void Insert(T row, int index) => items.Insert(Math.Min(index, items.Count), row);

        public void Remove(T row) => items.Remove(row);

        public bool HasFocus(T row) => false;

        public void Focus(T? row)
        {
        }
    }
}
