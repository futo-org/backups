using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Tests;

public sealed class ReconcilerTests
{
    [Fact]
    public void RowsThatStayAreUpdatedInPlaceAndMovedIntoTheNewOrder()
    {
        var list = new Rows();
        var reconciler = Reconciler(list);
        reconciler.Reconcile(["a", "b", "c"]);
        var b = reconciler.RowFor("b");

        reconciler.Reconcile(["c", "b", "d"]);

        Assert.Equal(["c", "b", "d"], list.Keys);
        Assert.Same(b, reconciler.RowFor("b"));
        Assert.Equal(4, reconciler.Created);
        Assert.Equal(1, b!.Updates);
    }

    [Fact]
    public void TheTrailingRowStaysLast()
    {
        var total = new Row("total");
        var list = new Rows();
        var reconciler = new Reconciler<string, string, Row>(list, item => item, item => new Row(item), (row, _) => row.Updates++, total);

        reconciler.Reconcile(["a"]);
        reconciler.Reconcile(["b", "a", "c"]);

        Assert.Equal(["b", "a", "c", "total"], list.Keys);
    }

    [Fact]
    public void AFocusedRowThatMovesKeepsFocus()
    {
        var list = new Rows();
        var reconciler = Reconciler(list);
        reconciler.Reconcile(["a", "b", "c"]);
        list.Focused = reconciler.RowFor("c");

        reconciler.Reconcile(["c", "b", "a"]);

        Assert.Same(reconciler.RowFor("c"), list.Focused);
    }

    [Theory]
    [InlineData(new[] { "a", "b", "c" }, 1, new[] { "a", "c" }, 1)]
    [InlineData(new[] { "a", "b", "c" }, 2, new[] { "a", "b" }, 1)]
    [InlineData(new[] { "a", "b", "c" }, 0, new[] { "c", "a" }, 1)]
    [InlineData(new[] { "a" }, 0, new string[0], null)]
    public void FocusMovesToTheRowNowAtTheRemovedRowsIndexElseThePreviousOne(string[] before, int focused, string[] after, int? expected) =>
        Assert.Equal(expected, Binding.Reconciler.FocusTarget(before, focused, after));

    [Fact]
    public void RemovingTheFocusedRowFocusesItsNeighbourOrTheFallback()
    {
        var list = new Rows();
        var reconciler = Reconciler(list);
        reconciler.Reconcile(["a", "b"]);
        list.Focused = reconciler.RowFor("b");

        reconciler.Reconcile(["a"]);
        Assert.Same(reconciler.RowFor("a"), list.Focused);

        reconciler.Reconcile([]);
        Assert.True(list.FellBack);
    }

    [Fact]
    public void ARepeatedKeyShowsOneRowThatCanBeRemoved()
    {
        var list = new Rows();
        var reconciler = Reconciler(list);
        reconciler.Reconcile(["a", "m", "m"]);
        Assert.Equal(["a", "m"], list.Keys);

        reconciler.Reconcile(["a"]);

        Assert.Equal(["a"], list.Keys);
        Assert.Equal(["a"], reconciler.Keys);
    }

    private static Reconciler<string, string, Row> Reconciler(Rows list) =>
        new(list, item => item, item => new Row(item), (row, _) => row.Updates++);

    private sealed class Row(string key)
    {
        public string Key => key;

        public int Updates { get; set; }
    }

    private sealed class Rows : IRowList<Row>
    {
        private readonly List<Row> rows = [];

        public IReadOnlyList<string> Keys => rows.Select(row => row.Key).ToList();

        public Row? Focused { get; set; }

        public bool FellBack { get; private set; }

        public int IndexOf(Row row) => rows.IndexOf(row);

        public void Insert(Row row, int index) => rows.Insert(Math.Min(index, rows.Count), row);

        public void Remove(Row row)
        {
            rows.Remove(row);
            if (Focused == row)
            {
                Focused = null;
            }
        }

        public bool HasFocus(Row row) => Focused == row;

        public void Focus(Row? row)
        {
            Focused = row;
            FellBack = row is null;
        }
    }
}
