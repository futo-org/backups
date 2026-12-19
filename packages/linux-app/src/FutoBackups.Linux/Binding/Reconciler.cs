namespace FutoBackups.Linux.Binding;

public interface IRowList<TRow>
    where TRow : class
{
    int IndexOf(TRow row);

    void Insert(TRow row, int index);

    void Remove(TRow row);

    bool HasFocus(TRow row);

    void Focus(TRow? row);
}

public sealed class Reconciler<T, TKey, TRow>(IRowList<TRow> list, Func<T, TKey> key, Func<T, TRow> create, Action<TRow, T> update, TRow? trailing = null)
    where TKey : notnull
    where TRow : class
{
    private readonly Dictionary<TKey, TRow> rows = [];
    private List<TKey> order = [];

    public int Created { get; private set; }

    public IReadOnlyList<TKey> Keys => order;

    public TRow? RowFor(TKey rowKey) => rows.GetValueOrDefault(rowKey);

    public void Reconcile(IReadOnlyList<T> items)
    {
        var unique = items.Select(item => (Item: item, Key: key(item))).DistinctBy(entry => entry.Key).ToList();
        var next = unique.Select(entry => entry.Key).ToList();
        var focused = order.FindIndex(rowKey => list.HasFocus(rows[rowKey]));
        var kept = next.ToHashSet();
        foreach (var gone in order.Where(rowKey => !kept.Contains(rowKey)).ToList())
        {
            list.Remove(rows[gone]);
            rows.Remove(gone);
        }

        for (var index = 0; index < unique.Count; index++)
        {
            if (rows.TryGetValue(next[index], out var row))
            {
                update(row, unique[index].Item);
                if (list.IndexOf(row) != index)
                {
                    list.Remove(row);
                    list.Insert(row, index);
                }
            }
            else
            {
                row = create(unique[index].Item);
                Created++;
                rows[next[index]] = row;
                list.Insert(row, index);
            }
        }

        if (trailing is not null && list.IndexOf(trailing) != unique.Count)
        {
            list.Remove(trailing);
            list.Insert(trailing, unique.Count);
        }

        var before = order;
        order = next;
        if (focused < 0) return;
        if (Reconciler.FocusTarget(before, focused, next) is { } target)
        {
            if (!list.HasFocus(rows[next[target]]))
            {
                list.Focus(rows[next[target]]);
            }
        }
        else
        {
            list.Focus(null);
        }
    }
}

public sealed class ListBoxRows(Gtk.ListBox list, Func<Gtk.Widget?> fallbackFocus) : IRowList<Gtk.ListBoxRow>
{
    public int IndexOf(Gtk.ListBoxRow row) => row.GetParent() is null ? -1 : row.GetIndex();

    public void Insert(Gtk.ListBoxRow row, int index) => list.Insert(row, index);

    public void Remove(Gtk.ListBoxRow row)
    {
        if (row.GetParent() is not null)
        {
            list.Remove(row);
        }
    }

    public bool HasFocus(Gtk.ListBoxRow row) => row.HasFocus || row.GetFocusChild() is not null;

    public void Focus(Gtk.ListBoxRow? row)
    {
        if (row is null || !(row.GrabFocus() || row.ChildFocus(Gtk.DirectionType.TabForward)))
        {
            fallbackFocus()?.GrabFocus();
        }
    }
}

public sealed class BoxChildren<TView>(Gtk.Box box, Func<TView, Gtk.Widget> widget, Func<Gtk.Widget?> fallbackFocus) : IRowList<TView>
    where TView : class
{
    public int IndexOf(TView view)
    {
        var target = widget(view);
        var index = 0;
        for (var child = box.GetFirstChild(); child is not null; child = child.GetNextSibling(), index++)
        {
            if (Same(child, target)) return index;
        }

        return -1;
    }

    public void Insert(TView view, int index)
    {
        Gtk.Widget? before = null;
        for (var child = box.GetFirstChild(); child is not null && index > 0; child = child.GetNextSibling(), index--)
        {
            before = child;
        }

        box.InsertChildAfter(widget(view), before);
    }

    public void Remove(TView view)
    {
        var target = widget(view);
        if (Same(target.GetParent(), box))
        {
            box.Remove(target);
        }
    }

    public bool HasFocus(TView view) => widget(view) is var target && (target.HasFocus || target.GetFocusChild() is not null);

    public void Focus(TView? view)
    {
        if (view is null || !widget(view).ChildFocus(Gtk.DirectionType.TabForward))
        {
            fallbackFocus()?.GrabFocus();
        }
    }

    private static bool Same(Gtk.Widget? widget, Gtk.Widget other) => widget is not null && widget.Handle.DangerousGetHandle() == other.Handle.DangerousGetHandle();
}

public sealed class AppendedRows<TRow>(Action<TRow> append, Action<TRow> remove, Func<TRow, bool> hasFocus, Action<TRow?> focus) : IRowList<TRow>
    where TRow : class
{
    private readonly List<TRow> rows = [];

    public int IndexOf(TRow row) => rows.IndexOf(row);

    public void Insert(TRow row, int index)
    {
        var at = Math.Min(index, rows.Count);
        var following = rows.GetRange(at, rows.Count - at);
        foreach (var moved in following)
        {
            remove(moved);
        }

        append(row);
        foreach (var moved in following)
        {
            append(moved);
        }

        rows.Insert(at, row);
    }

    public void Remove(TRow row)
    {
        if (rows.Remove(row))
        {
            remove(row);
        }
    }

    public bool HasFocus(TRow row) => hasFocus(row);

    public void Focus(TRow? row) => focus(row);
}

public static class PreferencesGroupRows
{
    public static AppendedRows<TRow> For<TRow>(Adw.PreferencesGroup group, Func<Gtk.Widget?> fallbackFocus)
        where TRow : Gtk.Widget =>
        new(group.Add, group.Remove, row => row.HasFocus || row.GetFocusChild() is not null, row =>
        {
            if (row is not null)
            {
                row.GrabFocus();
            }
            else
            {
                fallbackFocus()?.GrabFocus();
            }
        });
}

public static class Reconciler
{
    public static Reconciler<T, TKey, Gtk.ListBoxRow> ForListBox<T, TKey>(Gtk.ListBox list, Func<T, TKey> key, Func<T, Gtk.ListBoxRow> create, Action<Gtk.ListBoxRow, T> update, Gtk.ListBoxRow? trailing = null, Func<Gtk.Widget?>? fallbackFocus = null)
        where TKey : notnull =>
        new(new ListBoxRows(list, fallbackFocus ?? (() => list)), key, create, update, trailing);

    public static int? FocusTarget<TKey>(IReadOnlyList<TKey> before, int focused, IReadOnlyList<TKey> after)
    {
        var still = IndexOf(after, before[focused]);
        if (still >= 0) return still;
        if (focused < after.Count) return focused;
        return after.Count > 0 ? after.Count - 1 : null;
    }

    private static int IndexOf<TKey>(IReadOnlyList<TKey> keys, TKey wanted)
    {
        for (var index = 0; index < keys.Count; index++)
        {
            if (EqualityComparer<TKey>.Default.Equals(keys[index], wanted)) return index;
        }

        return -1;
    }
}
