using FutoBackups.Core.Restic;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class WarningsDialog : IDisposable
{
    public const int RowLimit = 500;
    public const int Width = 600;
    public const int ListHeight = 240;

    private readonly WarningsViewModel warnings;
    private readonly Bindings bindings = new();
    private readonly SheetHeight height;

    private WarningsDialog(WarningsViewModel warnings)
    {
        this.warnings = warnings;
        Dialog = Adw.Dialog.New();
        Dialog.SetContentWidth(Width);
        Dialog.SetTitle(warnings.Headline);
        A11y.DialogName(Dialog, warnings.Headline);

        var intro = Gtk.Label.New(warnings.Intro);
        intro.AddCssClass("dim-label");
        intro.SetWrap(true);
        intro.SetXalign(0);

        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        content.SetMarginTop(6);
        content.SetMarginEnd(24);
        content.SetMarginBottom(24);
        content.SetMarginStart(24);
        content.Append(intro);
        content.Append(List(out var copy));
        content.Append(Causes());

        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetMaxContentHeight(640);
        scroller.SetChild(content);
        var view = Adw.ToolbarView.New();
        view.AddTopBar(Adw.HeaderBar.New());
        view.SetContent(scroller);
        Dialog.SetChild(view);
        Dialog.FocusWidget = copy;
        height = new SheetHeight(Dialog, view, Width);
    }

    public Adw.Dialog Dialog { get; }

    public static Task ShowAsync(AppServices services, BackupWarnings shown)
    {
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var dialog = new WarningsDialog(new WarningsViewModel(services.Model, shown, services.Clipboard));
        if (!services.Dialogs.Present(dialog.Dialog, () =>
        {
            dialog.Dispose();
            closed.TrySetResult();
        }))
        {
            dialog.Dispose();
            closed.TrySetResult();
        }
        else if (services.Host.Window is { } window)
        {
            dialog.height.Follow(window, dialog.bindings);
        }

        return closed.Task;
    }

    public void Dispose()
    {
        height.Stop();
        bindings.Dispose();
        warnings.Dispose();
    }

    private Gtk.Box List(out Gtk.Button copy)
    {
        var title = Gtk.Label.New(null);
        title.AddCssClass("heading");
        title.AddCssClass("dim-label");
        title.SetHexpand(true);
        title.SetXalign(0);
        title.SetEllipsize(Pango.EllipsizeMode.End);
        bindings.Text(title, warnings, nameof(WarningsViewModel.ListTitle), () => warnings.ListTitle);

        var excludeAll = Gtk.Button.NewWithLabel(Text.OverviewExcludeAll);
        excludeAll.AddCssClass("flat");
        excludeAll.SetTooltipText(Text.OverviewExcludeAllToolTip);
        bindings.Visible(excludeAll, warnings, nameof(WarningsViewModel.CanExcludeAll), () => warnings.CanExcludeAll);
        bindings.Command(excludeAll, warnings.ExcludeAllCommand);

        copy = Gtk.Button.NewWithLabel(warnings.CopyLabel);
        copy.AddCssClass("flat");
        var copyButton = copy;
        bindings.On(warnings, nameof(WarningsViewModel.CopyLabel), () => copyButton.SetLabel(warnings.CopyLabel));
        bindings.Command(copy, warnings.CopyCommand);

        var header = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        header.Append(title);
        header.Append(excludeAll);
        header.Append(copy);

        var rows = Gtk.ListBox.New();
        rows.AddCssClass("warnings-list");
        rows.SetShowSeparators(true);
        rows.SetSelectionMode(Gtk.SelectionMode.None);
        foreach (var row in warnings.Rows.Take(RowLimit))
        {
            rows.Append(Row(row));
        }

        var list = Gtk.ScrolledWindow.New();
        list.AddCssClass("card");
        list.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        list.SetPropagateNaturalHeight(true);
        list.SetMaxContentHeight(ListHeight);
        list.SetChild(rows);

        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
        box.Append(header);
        box.Append(list);
        return box;
    }

    private Gtk.ListBoxRow Row(WarningRow warning)
    {
        var path = Gtk.Label.New(warning.Path);
        path.SetAttributes(Pango.Functions.AttrListFromString(Monospace.FamilyAttributes));
        path.AddCssClass("caption");
        path.SetEllipsize(Pango.EllipsizeMode.Middle);
        path.SetSelectable(true);
        path.SetXalign(0);
        path.SetTooltipText(warning.Path);
        var reason = Gtk.Label.New(warning.Reason);
        reason.AddCssClass("caption");
        reason.AddCssClass("dim-label");
        reason.SetWrap(true);
        reason.SetWrapMode(Pango.WrapMode.WordChar);
        reason.SetSelectable(true);
        reason.SetXalign(0);
        var text = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        text.SetHexpand(true);
        text.Append(path);
        text.Append(reason);

        var excluded = Gtk.Label.New(Text.FoldersExcluded);
        excluded.AddCssClass("dim-label");
        var inFolders = Gtk.Label.New(Text.OverviewInFolders);
        inFolders.AddCssClass("dim-label");
        inFolders.SetTooltipText(Text.OverviewInFoldersToolTip);
        var exclude = Gtk.Button.NewWithLabel(Text.OverviewExclude);
        exclude.AddCssClass("flat");
        exclude.SetTooltipText(Text.OverviewExcludeToolTip);
        A11y.Rename(exclude, warning.ExcludeName);
        bindings.Command(exclude, warning.ExcludeCommand);
        var end = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        end.SetValign(Gtk.Align.Center);
        end.Append(excluded);
        end.Append(inFolders);
        end.Append(exclude);
        bindings.On(warning, [nameof(WarningRow.IsExcluded), nameof(WarningRow.IsInFolders), nameof(WarningRow.CanExclude)], () =>
        {
            excluded.SetVisible(warning.IsExcluded);
            inFolders.SetVisible(warning.IsInFolders);
            exclude.SetVisible(warning.CanExclude);
        });

        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 10);
        box.SetMarginTop(7);
        box.SetMarginBottom(7);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        box.Append(text);
        box.Append(end);
        var row = Gtk.ListBoxRow.New();
        row.SetActivatable(false);
        row.SetChild(box);
        return row;
    }

    private static Gtk.Box Causes()
    {
        var heading = Gtk.Label.New(Text.OverviewCommonCauses);
        heading.AddCssClass("heading");
        heading.SetXalign(0);
        var grid = Gtk.Grid.New();
        grid.SetColumnSpacing(8);
        grid.SetRowSpacing(10);
        var causes = new (string[] Icon, string Text)[]
        {
            (LinuxIcons.LockCause, Text.OverviewCauseLocked),
            (LinuxIcons.PermissionCause, Text.OverviewCausePermission),
            (LinuxIcons.ChangedCause, Text.OverviewCauseChanged),
            (LinuxIcons.SkippedSource, Text.OverviewCauseSkippedMount),
        };
        for (var index = 0; index < causes.Length; index++)
        {
            var icon = LinuxIcons.Image(causes[index].Icon, 16);
            icon.AddCssClass("dim-label");
            icon.SetValign(Gtk.Align.Start);
            A11y.Hidden(icon);
            var label = Gtk.Label.New(causes[index].Text);
            label.SetWrap(true);
            label.SetHexpand(true);
            label.SetXalign(0);
            grid.Attach(icon, 0, index, 1, 1);
            grid.Attach(label, 1, index, 1, 1);
        }

        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 10);
        box.Append(heading);
        box.Append(grid);
        return box;
    }
}
