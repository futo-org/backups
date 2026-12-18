using System.Windows.Input;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Dialogs;

public enum BrowserClick
{
    None,
    Toggle,
    Open,
    Swallow,
}

public sealed class SnapshotBrowserDialog : IDisposable
{
    private readonly SnapshotBrowserViewModel browser;
    private readonly LinuxKnownFolders known;
    private readonly Bindings bindings = new();
    private readonly PathBar pathBar;
    private readonly Gio.ListStore store;
    private readonly Dictionary<nint, Cell> cells = [];
    private readonly Gtk.Button restoreButton;
    private IReadOnlyList<SnapshotEntry>? result;
    private bool closed;
    private bool emptyPending;

    private SnapshotBrowserDialog(AppServices services, Snapshot snapshot, BackupDestination source)
    {
        known = services.KnownFolders;
        browser = new SnapshotBrowserViewModel(snapshot, source, services.Model);
        Dialog = Adw.Dialog.New();
        Dialog.SetTitle(Text.RestoreFiles);
        Dialog.SetContentWidth(720);
        Dialog.SetContentHeight(560);
        Dialog.SetFollowsContentSize(false);
        Dialog.SetSizeRequest(360, 294);
        A11y.DialogName(Dialog, Text.RestoreFiles);

        var subtitle = Gtk.Label.New(null);
        subtitle.AddCssClass("dim-label");
        subtitle.SetWrap(true);
        subtitle.SetXalign(0);
        bindings.Text(subtitle, browser, nameof(SnapshotBrowserViewModel.Subtitle), () => browser.Subtitle);
        pathBar = new PathBar(browser);
        var top = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
        top.SetMarginStart(12);
        top.SetMarginEnd(12);
        top.SetMarginTop(6);
        top.SetMarginBottom(6);
        top.Append(subtitle);
        top.Append(pathBar.Root);

        store = Gio.ListStore.New(RowObject.GetGType());
        var columns = Gtk.ColumnView.New(Gtk.NoSelection.New(store));
        columns.SetShowRowSeparators(false);
        columns.SetShowColumnSeparators(false);
        columns.SetReorderable(false);
        columns.SetTabBehavior(Gtk.ListTabBehavior.Item);
        columns.AddCssClass("snapshot-browser");
        A11y.Label(columns, Text.RestoreFolderContents);
        columns.SetRowFactory(RowFactory());
        columns.AppendColumn(Column(string.Empty, 44, () => new CheckCell()));
        var name = Column(Text.RestoreName, 0, () => new NameCell(this));
        name.SetExpand(true);
        name.SetResizable(true);
        columns.AppendColumn(name);
        var date = Column(Text.RestoreDateModified, 180, () => new ValueCell(this, row => row.ModifiedShortText, row => row.ModifiedText));
        date.SetResizable(true);
        columns.AppendColumn(date);
        var size = Column(Text.RestoreSize, 96, () => new ValueCell(this, row => row.SizeText, null));
        size.SetResizable(true);
        columns.AppendColumn(size);
        columns.AppendColumn(Column(string.Empty, 44, () => new OpenCell(this)));
        void Activated(Gtk.ColumnView sender, Gtk.ColumnView.ActivateSignalArgs args)
        {
            if (store.GetObject(args.Position) is RowObject { Value: EntryRow row })
            {
                Act(row, row.Entry.IsDirectory ? BrowserClick.Open : BrowserClick.Toggle);
            }
        }

        columns.OnActivate += Activated;
        bindings.OnDispose(() => columns.OnActivate -= Activated);
        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetVexpand(true);
        scroller.SetChild(columns);

        var spinner = Spinners.Create(24, Text.RestoreLoadingFolder);
        spinner.SetHalign(Gtk.Align.Center);
        spinner.SetValign(Gtk.Align.Center);
        bindings.Visible(spinner, browser, nameof(SnapshotBrowserViewModel.IsLoading), () => browser.IsLoading);
        var overlay = Gtk.Overlay.New();
        overlay.SetChild(scroller);
        overlay.AddOverlay(spinner);
        overlay.AddOverlay(EmptyBox());

        var selection = Gtk.Label.New(null);
        selection.SetWrap(true);
        selection.SetLines(2);
        selection.SetEllipsize(Pango.EllipsizeMode.End);
        selection.SetXalign(0);
        selection.SetHexpand(true);
        bindings.Text(selection, browser, nameof(SnapshotBrowserViewModel.SelectionText), () => browser.SelectionText);
        bindings.CssClass(selection, "dim-label", browser, nameof(SnapshotBrowserViewModel.HasSelection), () => !browser.HasSelection);
        var clear = Gtk.Button.NewWithLabel(Text.RestoreClear);
        clear.AddCssClass("flat");
        bindings.Command(clear, browser.ClearCommand);
        bindings.Visible(clear, browser, nameof(SnapshotBrowserViewModel.HasSelection), () => browser.HasSelection);
        restoreButton = Gtk.Button.New();
        restoreButton.AddCssClass("suggested-action");
        restoreButton.SetReceivesDefault(true);
        bindings.On(browser, nameof(SnapshotBrowserViewModel.RestoreTitle), () => restoreButton.SetLabel(browser.RestoreTitle));
        bindings.Sensitive(restoreButton, browser, nameof(SnapshotBrowserViewModel.CanRestore), () => browser.CanRestore);
        bindings.On(browser, nameof(SnapshotBrowserViewModel.RestoreHelp), () =>
        {
            restoreButton.SetTooltipText(browser.RestoreHelp);
            A11y.Description(restoreButton, browser.RestoreHelp ?? string.Empty);
        });
        bindings.Clicked(restoreButton, () =>
        {
            if (!browser.CanRestore) return;
            result = browser.SelectedEntries;
            Dialog.Close();
        });
        var bottom = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        bottom.AddCssClass("toolbar");
        bottom.SetMarginStart(6);
        bottom.SetMarginEnd(6);
        bottom.Append(selection);
        bottom.Append(clear);
        bottom.Append(restoreButton);

        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        content.Append(top);
        content.Append(overlay);
        var view = Adw.ToolbarView.New();
        view.AddTopBar(Adw.HeaderBar.New());
        view.SetContent(content);
        view.AddBottomBar(bottom);
        Dialog.SetChild(view);
        Dialog.FocusWidget = columns;

        var narrow = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 500sp"));
        narrow.AddSetter(date, "visible", new GObject.Value(false));
        Dialog.AddBreakpoint(narrow);

        var shortcuts = Gtk.ShortcutController.New();
        shortcuts.AddShortcut(Gtk.Shortcut.New(Gtk.ShortcutTrigger.ParseString("<Alt>Left|<Alt>Up"), Gtk.CallbackAction.New((_, _) => Back())));
        Dialog.AddController(shortcuts);
        bindings.OnDispose(() => Dialog.RemoveController(shortcuts));
        var backButton = Gtk.GestureClick.New();
        backButton.SetButton(8);
        void BackPressed(Gtk.GestureClick sender, Gtk.GestureClick.PressedSignalArgs args) => _ = Back();
        backButton.OnPressed += BackPressed;
        bindings.OnDispose(() => backButton.OnPressed -= BackPressed);
        Dialog.AddController(backButton);

        bindings.On(browser, nameof(SnapshotBrowserViewModel.Rows), ShowRows);
        bindings.On(browser, nameof(SnapshotBrowserViewModel.DefaultButton), () => Dialog.SetDefaultWidget(browser.DefaultButton == DialogButton.Primary ? restoreButton : null));
    }

    public Adw.Dialog Dialog { get; }

    public static BrowserClick Click(bool isDirectory, int presses) => (isDirectory, presses) switch
    {
        (false, 1) => BrowserClick.Toggle,
        (false, 2) => BrowserClick.Swallow,
        (true, 2) => BrowserClick.Open,
        _ => BrowserClick.None,
    };

    public static Task<IReadOnlyList<SnapshotEntry>?> ShowAsync(AppServices services, Snapshot snapshot, BackupDestination source)
    {
        var dialog = new SnapshotBrowserDialog(services, snapshot, source);
        var done = new TaskCompletionSource<IReadOnlyList<SnapshotEntry>?>();
        void Closed()
        {
            var chosen = dialog.result;
            dialog.Dispose();
            done.TrySetResult(chosen);
        }

        if (services.Dialogs.Present(dialog.Dialog, Closed)) return done.Task;
        dialog.Dispose();
        return Task.FromResult<IReadOnlyList<SnapshotEntry>?>(null);
    }

    public void Dispose()
    {
        closed = true;
        foreach (var cell in cells.Values)
        {
            cell.Dispose();
        }

        cells.Clear();
        pathBar.Dispose();
        bindings.Dispose();
        browser.Dispose();
    }

    private Gtk.ColumnViewColumn Column(string title, int width, Func<Cell> create)
    {
        var factory = Gtk.SignalListItemFactory.New();
        void Setup(Gtk.SignalListItemFactory sender, Gtk.SignalListItemFactory.SetupSignalArgs args)
        {
            if (args.Object is not Gtk.ListItem item) return;
            var cell = create();
            cells[Key(item)] = cell;
            item.SetChild(cell.Root);
        }

        void Bind(Gtk.SignalListItemFactory sender, Gtk.SignalListItemFactory.BindSignalArgs args)
        {
            if (args.Object is Gtk.ListItem item && cells.TryGetValue(Key(item), out var cell) && item.GetItem() is RowObject { Value: EntryRow row })
            {
                cell.Bind(row);
            }
        }

        void Unbind(Gtk.SignalListItemFactory sender, Gtk.SignalListItemFactory.UnbindSignalArgs args)
        {
            if (args.Object is Gtk.ListItem item && cells.TryGetValue(Key(item), out var cell))
            {
                cell.Unbind();
            }
        }

        void Teardown(Gtk.SignalListItemFactory sender, Gtk.SignalListItemFactory.TeardownSignalArgs args)
        {
            if (args.Object is Gtk.ListItem item && cells.Remove(Key(item), out var cell))
            {
                cell.Dispose();
            }
        }

        factory.OnSetup += Setup;
        factory.OnBind += Bind;
        factory.OnUnbind += Unbind;
        factory.OnTeardown += Teardown;
        bindings.OnDispose(() =>
        {
            factory.OnSetup -= Setup;
            factory.OnBind -= Bind;
            factory.OnUnbind -= Unbind;
            factory.OnTeardown -= Teardown;
        });
        var column = Gtk.ColumnViewColumn.New(title, factory);
        if (width > 0)
        {
            column.SetFixedWidth(width);
        }

        return column;
    }

    private Gtk.SignalListItemFactory RowFactory()
    {
        var factory = Gtk.SignalListItemFactory.New();
        static void Bind(Gtk.SignalListItemFactory sender, Gtk.SignalListItemFactory.BindSignalArgs args)
        {
            if (args.Object is not Gtk.ColumnViewRow row || row.GetItem() is not RowObject { Value: EntryRow entry }) return;
            row.SetActivatable(true);
            row.SetSelectable(false);
            row.SetFocusable(true);
            row.SetAccessibleLabel(entry.Entry.Name);
            row.SetAccessibleDescription(entry.ShowsPath ? entry.DisplayPath : string.Empty);
        }

        factory.OnBind += Bind;
        bindings.OnDispose(() => factory.OnBind -= Bind);
        return factory;
    }

    private void Clicks(Gtk.Widget widget, Cell cell)
    {
        var gesture = Gtk.GestureClick.New();
        gesture.SetButton(1);
        void Pressed(Gtk.GestureClick sender, Gtk.GestureClick.PressedSignalArgs args)
        {
            if (cell.Row is not { } row) return;
            var click = Click(row.Entry.IsDirectory, args.NPress);
            if (click == BrowserClick.None) return;
            sender.SetState(Gtk.EventSequenceState.Claimed);
            Act(row, click);
        }

        gesture.OnPressed += Pressed;
        cell.Lifetime.OnDispose(() => gesture.OnPressed -= Pressed);
        widget.AddController(gesture);
    }

    private void Act(EntryRow row, BrowserClick click)
    {
        switch (click)
        {
            case BrowserClick.Toggle:
                Execute(row.ToggleCommand);
                break;
            case BrowserClick.Open:
                GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
                {
                    if (!closed)
                    {
                        Execute(row.OpenCommand);
                    }

                    return false;
                }));
                break;
        }
    }

    private bool Back()
    {
        if (!browser.BackCommand.CanExecute(null)) return false;
        browser.BackCommand.Execute(null);
        return true;
    }

    private Gtk.Box EmptyBox()
    {
        var icon = Gtk.Image.New();
        icon.SetPixelSize(48);
        icon.AddCssClass("dim-label");
        A11y.Hidden(icon);
        var text = Gtk.Label.New(null);
        text.AddCssClass("dim-label");
        text.SetWrap(true);
        text.SetWrapMode(Pango.WrapMode.WordChar);
        text.SetJustify(Gtk.Justification.Center);
        text.SetMaxWidthChars(40);
        var retry = Gtk.Button.NewWithLabel(Text.CommonTryAgain);
        retry.AddCssClass("pill");
        retry.SetHalign(Gtk.Align.Center);
        bindings.Command(retry, browser.RetryCommand);
        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        box.SetHalign(Gtk.Align.Center);
        box.SetValign(Gtk.Align.Center);
        box.SetMarginStart(24);
        box.SetMarginEnd(24);
        box.Append(icon);
        box.Append(text);
        box.Append(retry);
        void ShowSettled()
        {
            var shows = browser.ShowsEmpty;
            var announce = shows && (!box.GetVisible() || text.GetText() != browser.EmptyText);
            icon.SetFromGicon(LinuxIcons.Themed(browser.ShowsRetry ? LinuxIcons.Warning : LinuxIcons.Folder));
            text.SetText(browser.EmptyText);
            text.SetSelectable(browser.ShowsRetry);
            retry.SetVisible(browser.ShowsRetry);
            box.SetVisible(shows);
            if (announce)
            {
                A11y.Announce(box, browser.EmptyText, Gtk.AccessibleAnnouncementPriority.Medium);
            }
        }

        box.SetVisible(false);
        bindings.On(browser, [nameof(SnapshotBrowserViewModel.ShowsEmpty), nameof(SnapshotBrowserViewModel.ShowsRetry), nameof(SnapshotBrowserViewModel.EmptyText)], () =>
        {
            if (emptyPending) return;
            emptyPending = true;
            GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
            {
                emptyPending = false;
                if (!closed)
                {
                    ShowSettled();
                }

                return false;
            }));
        });
        return box;
    }

    private void ShowRows()
    {
        var rows = browser.Rows;
        store.Splice(0, store.GetNItems(), [.. rows.Select(row => (GObject.Object)RowObject.For(row))], (uint)rows.Count);
    }

    private static nint Key(Gtk.ListItem item) => item.Handle.DangerousGetHandle();

    private static void Execute(ICommand command)
    {
        if (command.CanExecute(null))
        {
            command.Execute(null);
        }
    }

    private abstract class Cell : IDisposable
    {
        private Bindings? bound;

        public Bindings Lifetime { get; } = new();

        public abstract Gtk.Widget Root { get; }

        public EntryRow? Row { get; private set; }

        public void Bind(EntryRow row)
        {
            Unbind();
            Row = row;
            bound = new Bindings();
            Show(row, bound);
        }

        public void Unbind()
        {
            bound?.Dispose();
            bound = null;
            Row = null;
        }

        public void Dispose()
        {
            Unbind();
            Lifetime.Dispose();
        }

        protected abstract void Show(EntryRow row, Bindings rowBindings);
    }

    private sealed class CheckCell : Cell
    {
        private readonly Gtk.CheckButton check = Gtk.CheckButton.New();

        public CheckCell() => check.SetHalign(Gtk.Align.Center);

        public override Gtk.Widget Root => check;

        protected override void Show(EntryRow row, Bindings rowBindings)
        {
            A11y.Label(check, row.Entry.Name);
            check.SetName("include:" + row.Entry.Name);
            rowBindings.Check(check, row, nameof(EntryRow.IsIncluded), () => row.IsIncluded, included => row.IsIncluded = included);
            rowBindings.Sensitive(check, row, nameof(EntryRow.IsSelectable), () => row.IsSelectable);
            rowBindings.Tooltip(check, row, nameof(EntryRow.CoveredHelp), () => row.CoveredHelp);
        }
    }

    private sealed class NameCell : Cell
    {
        private readonly LinuxKnownFolders known;
        private readonly Gtk.Box root = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        private readonly Gtk.Image icon = Gtk.Image.New();
        private readonly Gtk.Label name = Gtk.Label.New(null);
        private readonly Gtk.Label path = Gtk.Label.New(null);

        public NameCell(SnapshotBrowserDialog owner)
        {
            known = owner.known;
            A11y.Hidden(icon);
            name.SetEllipsize(Pango.EllipsizeMode.Middle);
            name.SetXalign(0);
            path.AddCssClass("dim-label");
            path.AddCssClass("caption");
            path.SetEllipsize(Pango.EllipsizeMode.Middle);
            path.SetXalign(0);
            var text = Gtk.Box.New(Gtk.Orientation.Vertical, 1);
            text.SetValign(Gtk.Align.Center);
            text.Append(name);
            text.Append(path);
            root.Append(icon);
            root.Append(text);
            owner.Clicks(root, this);
        }

        public override Gtk.Widget Root => root;

        protected override void Show(EntryRow row, Bindings rowBindings)
        {
            icon.SetFromGicon(LinuxIcons.ForEntry(row.Entry.Kind, row.ShowsPath ? row.DisplayPath : row.Entry.Name, row.ShowsPath, known.Home, known.Directories));
            name.SetText(row.Entry.Name);
            path.SetText(row.ShowsPath ? Format.AbbreviatedPath(row.DisplayPath, known.Home, PathStyle.Unix) : string.Empty);
            path.SetVisible(row.ShowsPath);
        }
    }

    private sealed class ValueCell : Cell
    {
        private readonly Func<EntryRow, string> text;
        private readonly Func<EntryRow, string>? tooltip;
        private readonly Gtk.Label label = Gtk.Label.New(null);

        public ValueCell(SnapshotBrowserDialog owner, Func<EntryRow, string> text, Func<EntryRow, string>? tooltip)
        {
            this.text = text;
            this.tooltip = tooltip;
            label.AddCssClass("dim-label");
            label.SetXalign(0);
            label.SetEllipsize(Pango.EllipsizeMode.End);
            owner.Clicks(label, this);
        }

        public override Gtk.Widget Root => label;

        protected override void Show(EntryRow row, Bindings rowBindings)
        {
            var shown = text(row);
            label.SetText(shown);
            label.SetTooltipText(shown == Text.RestoreNoValue ? null : tooltip?.Invoke(row));
            if (shown == Text.RestoreNoValue)
            {
                label.RemoveCssClass("numeric");
            }
            else
            {
                label.AddCssClass("numeric");
            }
        }
    }

    private sealed class OpenCell : Cell
    {
        private readonly Gtk.Button open = Gtk.Button.NewFromIconName(LinuxIcons.Next[0]);

        public OpenCell(SnapshotBrowserDialog owner)
        {
            open.AddCssClass("flat");
            open.AddCssClass("circular");
            open.SetHalign(Gtk.Align.Center);
            open.SetValign(Gtk.Align.Center);
            Lifetime.Clicked(open, () =>
            {
                if (Row is { } row)
                {
                    owner.Act(row, BrowserClick.Open);
                }
            });
        }

        public override Gtk.Widget Root => open;

        protected override void Show(EntryRow row, Bindings rowBindings)
        {
            open.SetVisible(row.Entry.IsDirectory);
            open.SetTooltipText(row.OpenLabel);
            A11y.Label(open, row.OpenLabel);
        }
    }
}
