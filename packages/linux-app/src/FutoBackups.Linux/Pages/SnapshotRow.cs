using System.Windows.Input;

using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public sealed class SnapshotRow : ISnapshotRowView
{
    private readonly HistoryViewModel history;
    private readonly Bindings bindings = new();
    private readonly Gtk.Image badge;
    private readonly Gtk.Box content;
    private readonly Gtk.Label time;
    private readonly Gtk.Label latest;
    private readonly Gtk.Label summary;
    private readonly Gtk.Box meta;
    private readonly Gtk.Box added;
    private readonly Gtk.Label addedText;
    private readonly Gtk.Button warnings;
    private readonly Gtk.Label warningsText;
    private readonly Gtk.Label shortId;
    private readonly Gtk.Box actions;
    private readonly Gtk.Button browse;
    private readonly Gtk.Button restore;

    public SnapshotRow(HistoryViewModel history, bool narrow, bool stacked)
    {
        this.history = history;
        badge = LinuxIcons.Image(LinuxIcons.SnapshotsTile, 16);
        badge.AddCssClass("snapshot-badge");
        A11y.Hidden(badge);

        time = Gtk.Label.New(null);
        time.AddCssClass("heading");
        time.SetXalign(0);
        latest = Gtk.Label.New(Text.HistoryLatest);
        latest.AddCssClass("latest-pill");
        latest.AddCssClass("caption-heading");
        latest.SetValign(Gtk.Align.Center);
        var timeLine = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        timeLine.Append(time);
        timeLine.Append(latest);
        summary = Gtk.Label.New(null);
        summary.AddCssClass("dim-label");
        summary.SetWrap(true);
        summary.SetMaxWidthChars(12);
        summary.SetXalign(0);
        var info = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        info.SetHexpand(true);
        info.SetValign(Gtk.Align.Center);
        info.Append(timeLine);
        info.Append(summary);

        var addedIcon = LinuxIcons.Image(LinuxIcons.StatusNames(StatusIcon.Upload), 16);
        addedIcon.AddCssClass("success");
        A11y.Hidden(addedIcon);
        addedText = Gtk.Label.New(null);
        addedText.AddCssClass("dim-label");
        addedText.AddCssClass("caption");
        addedText.AddCssClass("numeric");
        addedText.SetEllipsize(Pango.EllipsizeMode.End);
        added = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        added.SetTooltipText(Text.HistoryNewDataUploaded);
        added.Append(addedIcon);
        added.Append(addedText);

        var warningIcon = LinuxIcons.Image(LinuxIcons.Warning);
        warningIcon.AddCssClass("warning");
        A11y.Hidden(warningIcon);
        warningsText = Gtk.Label.New(null);
        warningsText.AddCssClass("caption-heading");
        warningsText.SetEllipsize(Pango.EllipsizeMode.End);
        var warningsContent = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        warningsContent.Append(warningIcon);
        warningsContent.Append(warningsText);
        warnings = Gtk.Button.New();
        warnings.AddCssClass("flat");
        warnings.SetChild(warningsContent);
        warnings.SetTooltipText(Text.HistoryCouldNotBackUpSome);

        shortId = Gtk.Label.New(null);
        shortId.AddCssClass("monospace");
        shortId.AddCssClass("caption");
        shortId.AddCssClass("dim-label");
        shortId.SetEllipsize(Pango.EllipsizeMode.End);

        meta = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        meta.SetValign(Gtk.Align.Center);
        meta.Append(added);
        meta.Append(warnings);
        meta.Append(shortId);

        browse = Gtk.Button.NewWithLabel(Text.HistoryBrowseFiles);
        restore = Gtk.Button.NewWithLabel(Text.HistoryRestoreAll);
        actions = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        actions.SetValign(Gtk.Align.Center);
        actions.Append(browse);
        actions.Append(restore);

        content = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        content.SetHexpand(true);
        content.Append(info);
        content.Append(meta);
        content.Append(actions);

        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        box.SetMarginTop(10);
        box.SetMarginBottom(10);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        box.Append(badge);
        box.Append(content);

        Root = Adw.PreferencesRow.New();
        Root.SetActivatable(false);
        Root.SetSelectable(false);
        Root.SetFocusable(false);
        Root.SetChild(box);

        bindings.Clicked(warnings, () => Execute(history.ShowWarningsCommand));
        bindings.Clicked(browse, () => Execute(history.BrowseCommand));
        bindings.Clicked(restore, () => Execute(history.RestoreCommand));
        SetLayout(narrow, stacked);
    }

    public Adw.PreferencesRow Root { get; }

    public SnapshotItem? Item { get; private set; }

    public bool Show(SnapshotItem item)
    {
        if (Item == item) return false;
        var onlyRestoreChanged = Item is { } shown && shown with { CanRestore = item.CanRestore, RestoreHelp = item.RestoreHelp } == item;
        Item = item;
        if (!onlyRestoreChanged)
        {
            ShowDetails(item);
        }

        restore.SetTooltipText(item.RestoreHelp);
        A11y.Description(restore, item.RestoreDescription);
        RefreshSensitivity();
        return true;
    }

    public void RefreshSensitivity()
    {
        if (Item is not { } item) return;
        warnings.SetSensitive(history.ShowWarningsCommand.CanExecute(item));
        browse.SetSensitive(history.BrowseCommand.CanExecute(item));
        restore.SetSensitive(history.RestoreCommand.CanExecute(item) && item.CanRestore);
    }

    public void SetLayout(bool narrow, bool stacked)
    {
        badge.SetValign(narrow ? Gtk.Align.Start : Gtk.Align.Center);
        content.SetOrientation(narrow ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal);
        content.SetSpacing(narrow ? 6 : 12);
        meta.SetHalign(narrow ? Gtk.Align.Start : Gtk.Align.End);
        actions.SetHalign(narrow ? Gtk.Align.Start : Gtk.Align.End);
        actions.SetOrientation(stacked ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal);
    }

    public static string KeptTogether(string summary) => string.Join(" · ", summary.Split(" · ").Select(part => part.Replace(' ', '\u00A0')));

    public bool Focus() => Root.ChildFocus(Gtk.DirectionType.TabForward);

    public void Dispose() => bindings.Dispose();

    private void ShowDetails(SnapshotItem item)
    {
        A11y.Label(Root, item.TimeTooltip);
        Root.SetTooltipText(item.IsPartialDiskSnapshot ? item.DiskSnapshotTooltip : null);
        A11y.Description(Root, item.DiskSnapshotTooltip);
        badge.SetFromGicon(LinuxIcons.Themed(item.IsLatest ? LinuxIcons.Done : LinuxIcons.SnapshotsTile));
        if (item.IsLatest)
        {
            badge.AddCssClass("latest");
        }
        else
        {
            badge.RemoveCssClass("latest");
        }

        time.SetText(item.TimeText);
        time.SetTooltipText(item.TimeTooltip);
        latest.SetVisible(item.IsLatest);
        summary.SetText(KeptTogether(item.Summary));
        summary.SetVisible(item.Summary.Length > 0);
        added.SetVisible(item.HasAdded);
        addedText.SetText(item.AddedText);
        warnings.SetVisible(item.HasWarnings);
        warningsText.SetText(item.HasWarnings ? item.WarningsText : string.Empty);
        A11y.Label(warnings, item.HasWarnings ? item.WarningsText : Text.HistoryCouldNotBackUpSome);
        shortId.SetText(item.ShortId);
        A11y.Description(browse, item.TimeTooltip);
    }

    private void Execute(ICommand command)
    {
        if (Item is { } item && command.CanExecute(item))
        {
            command.Execute(item);
        }
    }
}

public sealed class SnapshotDayGroup : ISnapshotDayView<SnapshotRow>
{
    private readonly Gtk.ListBox list;

    public SnapshotDayGroup(Func<Gtk.Widget?> fallbackFocus)
    {
        list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        Root = Adw.PreferencesGroup.New();
        Root.Add(list);
        Rows = new DayRows(list, fallbackFocus);
    }

    public Adw.PreferencesGroup Root { get; }

    public IRowList<SnapshotRow> Rows { get; }

    public void Show(SnapshotDay day) => Root.SetTitle(Markup.Plain(day.Title));

    private sealed class DayRows(Gtk.ListBox list, Func<Gtk.Widget?> fallbackFocus) : IRowList<SnapshotRow>
    {
        public int IndexOf(SnapshotRow row) => row.Root.GetParent() is null ? -1 : row.Root.GetIndex();

        public void Insert(SnapshotRow row, int index) => list.Insert(row.Root, index);

        public void Remove(SnapshotRow row)
        {
            if (row.Root.GetParent() is not null)
            {
                list.Remove(row.Root);
            }
        }

        public bool HasFocus(SnapshotRow row) => row.Root.HasFocus || row.Root.GetFocusChild() is not null;

        public void Focus(SnapshotRow? row)
        {
            if (row?.Focus() != true)
            {
                fallbackFocus()?.GrabFocus();
            }
        }
    }
}
