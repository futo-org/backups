using System.Runtime.CompilerServices;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class ExclusionListDialog : IDisposable
{
    public const string SearchName = "exclusion-search";
    public const string ListName = "exclusion-list";

    private readonly ExclusionListViewModel exclusions;
    private readonly Bindings bindings = new();
    private readonly Gio.ListStore store;
    private readonly Gtk.MultiSelection selection;
    private readonly Gtk.ListView list;
    private readonly Gtk.SearchEntry search;
    private readonly Dictionary<nint, Cell> cells = [];
    private bool restoring;

    private ExclusionListDialog(AppModel model)
    {
        exclusions = new ExclusionListViewModel(model);
        Dialog = Adw.Dialog.New();
        Dialog.SetTitle(Text.FoldersExcluded);
        Dialog.SetContentWidth(560);
        Dialog.SetContentHeight(520);
        Dialog.SetFollowsContentSize(false);
        A11y.DialogName(Dialog, Text.FoldersExcluded);

        search = Gtk.SearchEntry.New();
        search.SetName(SearchName);
        search.SetHexpand(true);
        search.SetPlaceholderText(Text.FoldersSearch);
        search.SetKeyCaptureWidget(Dialog);
        A11y.Label(search, Text.FoldersSearch);
        bindings.Signal<Gtk.SearchEntry>(handler => search.OnSearchChanged += handler, handler => search.OnSearchChanged -= handler, (_, _) => exclusions.Query = search.GetText());
        AddKeys(search, Gtk.PropagationPhase.Capture, "Escape", () =>
        {
            if (search.GetText().Length > 0)
            {
                search.SetText(string.Empty);
            }
            else
            {
                Dialog.Close();
            }

            return true;
        });
        var count = Gtk.Label.New(null);
        count.AddCssClass("dim-label");
        count.AddCssClass("caption");
        count.AddCssClass("numeric");
        bindings.Text(count, exclusions, nameof(ExclusionListViewModel.CountText), () => exclusions.CountText);
        var searchBar = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        searchBar.SetMarginTop(6);
        searchBar.SetMarginBottom(6);
        searchBar.SetMarginStart(12);
        searchBar.SetMarginEnd(12);
        searchBar.Append(search);
        searchBar.Append(count);

        store = Gio.ListStore.New(RowObject.GetGType());
        selection = Gtk.MultiSelection.New(store);
        var factory = Gtk.SignalListItemFactory.New();
        bindings.Signal<Gtk.SignalListItemFactory, Gtk.SignalListItemFactory.SetupSignalArgs>(handler => factory.OnSetup += handler, handler => factory.OnSetup -= handler, (_, args) => Setup((Gtk.ListItem)args.Object));
        bindings.Signal<Gtk.SignalListItemFactory, Gtk.SignalListItemFactory.BindSignalArgs>(handler => factory.OnBind += handler, handler => factory.OnBind -= handler, (_, args) => Bind((Gtk.ListItem)args.Object));
        bindings.Signal<Gtk.SignalListItemFactory, Gtk.SignalListItemFactory.TeardownSignalArgs>(handler => factory.OnTeardown += handler, handler => factory.OnTeardown -= handler, (_, args) => Teardown((Gtk.ListItem)args.Object));
        list = Gtk.ListView.New(selection, factory);
        list.SetName(ListName);
        list.SetEnableRubberband(true);
        A11y.Label(list, Text.FoldersExcluded);
        AddKeys(list, Gtk.PropagationPhase.Bubble, "Delete|KP_Delete", () =>
        {
            if (!exclusions.HasSelection) return false;
            exclusions.RemoveSelectedCommand.Execute(null);
            return true;
        });
        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        scroller.SetChild(list);
        var frame = Gtk.Frame.New(null);
        frame.SetMarginTop(12);
        frame.SetMarginBottom(12);
        frame.SetMarginStart(12);
        frame.SetMarginEnd(12);
        frame.SetChild(scroller);

        var selected = Gtk.Label.New(null);
        selected.AddCssClass("dim-label");
        selected.SetEllipsize(Pango.EllipsizeMode.End);
        selected.SetMarginStart(6);
        string? announced = null;
        bindings.On(exclusions, nameof(ExclusionListViewModel.SelectionText), () =>
        {
            selected.SetText(exclusions.SelectionText);
            if (announced is not null && announced != exclusions.SelectionText)
            {
                A11y.Announce(selected, exclusions.SelectionText, Gtk.AccessibleAnnouncementPriority.Medium);
            }

            announced = exclusions.SelectionText;
        });
        var remove = Gtk.Button.NewWithLabel(Text.CommonRemove);
        remove.SetMarginEnd(6);
        bindings.Command(remove, exclusions.RemoveSelectedCommand, extra: () => exclusions.HasSelection, extraSource: exclusions, extraNames: [nameof(ExclusionListViewModel.HasSelection)]);
        var actions = Gtk.ActionBar.New();
        actions.PackStart(selected);
        actions.PackEnd(remove);

        var view = Adw.ToolbarView.New();
        view.AddTopBar(Adw.HeaderBar.New());
        view.AddTopBar(searchBar);
        view.SetContent(frame);
        view.AddBottomBar(actions);
        Dialog.SetChild(view);
        AddKeys(Dialog, Gtk.PropagationPhase.Bubble, "<Control>f", () => search.GrabFocus());
        Dialog.FocusWidget = list;

        bindings.Signal<Gtk.SelectionModel, Gtk.SelectionModel.SelectionChangedSignalArgs>(handler => selection.OnSelectionChanged += handler, handler => selection.OnSelectionChanged -= handler, (_, _) =>
        {
            if (!restoring)
            {
                exclusions.Select(SelectedRows());
            }
        });
        bindings.On(exclusions, nameof(ExclusionListViewModel.Rows), ShowRows);
    }

    public Adw.Dialog Dialog { get; }

    public static Task ShowAsync(AppServices services) => Show(services).Closed;

    internal static (ExclusionListDialog? Shown, Task Closed) Show(AppServices services)
    {
        var dialog = new ExclusionListDialog(services.Model);
        var closed = new TaskCompletionSource();
        if (services.Dialogs.Present(dialog.Dialog, () =>
        {
            dialog.Dispose();
            closed.TrySetResult();
        }))
        {
            return (dialog, closed.Task);
        }

        dialog.Dispose();
        return (null, Task.CompletedTask);
    }

    public void Dispose()
    {
        bindings.Dispose();
        foreach (var cell in cells.Values)
        {
            cell.Bindings.Dispose();
        }

        cells.Clear();
        exclusions.Dispose();
    }

    private static nint Key(Gtk.ListItem item) => item.Handle.DangerousGetHandle();

    private void AddKeys(Gtk.Widget owner, Gtk.PropagationPhase phase, string trigger, Func<bool> run)
    {
        var live = new StrongBox<Func<bool>?>(run);
        var keys = Gtk.ShortcutController.New();
        keys.SetScope(Gtk.ShortcutScope.Local);
        keys.SetPropagationPhase(phase);
        keys.AddShortcut(Gtk.Shortcut.New(Gtk.ShortcutTrigger.ParseString(trigger), Callback(live)));
        owner.AddController(keys);
        bindings.OnDispose(() =>
        {
            owner.RemoveController(keys);
            live.Value = null;
        });
    }

    // GirCore roots this delegate until the action is destroyed, so it must reach neither the controller that owns the
    // action nor, once the dialog is gone, the dialog.
    private static Gtk.CallbackAction Callback(StrongBox<Func<bool>?> live) => Gtk.CallbackAction.New((_, _) => live.Value?.Invoke() ?? false);

    private void Setup(Gtk.ListItem item)
    {
        var cell = new Cell();
        cells[Key(item)] = cell;
        item.SetChild(cell.Root);
        cell.Bindings.Notify(item, "selected", () => cell.ShowSelected(item.GetSelected()));
        cell.Bindings.Notify(cell.Check, "active", () =>
        {
            if (cell.Syncing || cell.Check.GetActive() == item.GetSelected()) return;
            if (cell.Check.GetActive())
            {
                selection.SelectItem(item.GetPosition(), false);
            }
            else
            {
                selection.UnselectItem(item.GetPosition());
            }
        });
    }

    private void Teardown(Gtk.ListItem item)
    {
        if (cells.Remove(Key(item), out var cell))
        {
            cell.Bindings.Dispose();
        }
    }

    private void Bind(Gtk.ListItem item)
    {
        if (!cells.TryGetValue(Key(item), out var cell) || item.GetItem() is not RowObject { Value: ExclusionRow row }) return;
        cell.Label.SetText(row.Label);
        cell.Exception.SetVisible(row.IsException);
        cell.Root.SetTooltipText(row.Pattern);
        item.SetAccessibleLabel(row.Name);
        cell.ShowSelected(item.GetSelected());
    }

    private void ShowRows()
    {
        var rows = exclusions.Rows;
        var hadFocus = list.HasFocus || list.GetFocusChild() is not null;
        var focusAt = FirstSelected() ?? 0;
        restoring = true;
        try
        {
            store.Splice(0, store.GetNItems(), [.. rows.Select(row => (GObject.Object)RowObject.For(row))], (uint)rows.Count);
            for (var index = 0; index < rows.Count; index++)
            {
                if (exclusions.IsSelected(rows[index]))
                {
                    selection.SelectItem((uint)index, false);
                }
            }
        }
        finally
        {
            restoring = false;
        }

        exclusions.Select(SelectedRows());
        if (!hadFocus) return;
        if (rows.Count > 0)
        {
            list.ScrollTo((uint)Math.Min(focusAt, rows.Count - 1), Gtk.ListScrollFlags.Focus, null);
        }
        else
        {
            search.GrabFocus();
        }
    }

    private int? FirstSelected()
    {
        for (uint index = 0; index < store.GetNItems(); index++)
        {
            if (selection.IsSelected(index)) return (int)index;
        }

        return null;
    }

    private List<ExclusionRow> SelectedRows()
    {
        var rows = new List<ExclusionRow>();
        for (uint index = 0; index < store.GetNItems(); index++)
        {
            if (selection.IsSelected(index) && store.GetObject(index) is RowObject { Value: ExclusionRow row })
            {
                rows.Add(row);
            }
        }

        return rows;
    }

    private sealed class Cell
    {
        public Cell()
        {
            Check = Gtk.CheckButton.New();
            Check.SetFocusable(false);
            Check.SetFocusOnClick(false);
            Check.SetValign(Gtk.Align.Center);
            A11y.Hidden(Check);
            Label = Gtk.Label.New(null);
            Label.AddCssClass("monospace");
            Label.SetHexpand(true);
            Label.SetXalign(0);
            Label.SetEllipsize(Pango.EllipsizeMode.Middle);
            Exception = Gtk.Label.New(Text.FoldersException);
            Exception.AddCssClass("dim-label");
            Exception.AddCssClass("caption");
            Root = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
            Root.SetMarginTop(6);
            Root.SetMarginBottom(6);
            Root.SetMarginStart(10);
            Root.SetMarginEnd(10);
            Root.Append(Check);
            Root.Append(Label);
            Root.Append(Exception);
        }

        public Gtk.Box Root { get; }

        public Gtk.CheckButton Check { get; }

        public Gtk.Label Label { get; }

        public Gtk.Label Exception { get; }

        public Bindings Bindings { get; } = new();

        public bool Syncing { get; private set; }

        public void ShowSelected(bool selected)
        {
            if (Check.GetActive() == selected) return;
            Syncing = true;
            try
            {
                Check.SetActive(selected);
            }
            finally
            {
                Syncing = false;
            }
        }
    }
}
