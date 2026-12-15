using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public interface ISnapshotDayView<TRow>
    where TRow : class
{
    IRowList<TRow> Rows { get; }

    void Show(SnapshotDay day);
}

public interface ISnapshotRowView : IDisposable
{
    bool Show(SnapshotItem item);
}

public sealed class SnapshotList<TDay, TRow>
    where TDay : class, ISnapshotDayView<TRow>
    where TRow : class, ISnapshotRowView
{
    private readonly Reconciler<SnapshotDay, DateTime, TDay> days;
    private readonly Dictionary<TDay, Reconciler<SnapshotItem, string, TRow>> rowsOfDay = [];
    private readonly Func<SnapshotDay, TDay> createDay;
    private readonly Func<SnapshotItem, TRow> createRow;
    private HashSet<TRow> live = [];

    public SnapshotList(IRowList<TDay> list, Func<SnapshotDay, TDay> createDay, Func<SnapshotItem, TRow> createRow)
    {
        this.createDay = createDay;
        this.createRow = createRow;
        days = new Reconciler<SnapshotDay, DateTime, TDay>(list, DayKey, CreateDay, UpdateDay);
    }

    public int RowsCreated { get; private set; }

    public int RowsChanged { get; private set; }

    public IReadOnlyCollection<TRow> Rows => live;

    private static DateTime DayKey(SnapshotDay day) => day.Snapshots.Count > 0 ? day.Snapshots[0].Snapshot.Time.ToLocalTime().Date : DateTime.MinValue;

    public void Show(IReadOnlyList<SnapshotDay> shown)
    {
        days.Reconcile(shown);
        var kept = days.Keys.Select(days.RowFor).OfType<TDay>().ToHashSet();
        foreach (var gone in rowsOfDay.Keys.Where(day => !kept.Contains(day)).ToList())
        {
            rowsOfDay.Remove(gone);
        }

        var current = new HashSet<TRow>();
        foreach (var rows in rowsOfDay.Values)
        {
            foreach (var key in rows.Keys)
            {
                if (rows.RowFor(key) is { } row)
                {
                    current.Add(row);
                }
            }
        }

        foreach (var row in live.Where(row => !current.Contains(row)))
        {
            row.Dispose();
        }

        live = current;
    }

    private TDay CreateDay(SnapshotDay day)
    {
        var view = createDay(day);
        view.Show(day);
        var rows = new Reconciler<SnapshotItem, string, TRow>(view.Rows, item => item.Snapshot.Id, CreateRow, UpdateRow);
        rowsOfDay[view] = rows;
        rows.Reconcile(day.Snapshots);
        return view;
    }

    private void UpdateDay(TDay view, SnapshotDay day)
    {
        view.Show(day);
        rowsOfDay[view].Reconcile(day.Snapshots);
    }

    private TRow CreateRow(SnapshotItem item)
    {
        RowsCreated++;
        var row = createRow(item);
        row.Show(item);
        return row;
    }

    private void UpdateRow(TRow row, SnapshotItem item)
    {
        if (row.Show(item))
        {
            RowsChanged++;
        }
    }
}
