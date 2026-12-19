using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public static class RunRow
{
    public static string Tint(StatusIcon icon) => icon switch
    {
        StatusIcon.Check => "success",
        StatusIcon.Warning => "warning",
        StatusIcon.Cross => "error",
        StatusIcon.Download or StatusIcon.Upload => "accent",
        _ => "dim-label",
    };

    public static string? SupportCode(RunItem run) => run.HasSupportLog && run.HasSupportCode ? run.SupportCodeText : null;

    public static Gtk.ListBoxRow Create(RunItem run, HistoryViewModel history, Bindings bindings)
    {
        Gtk.Widget prefix;
        if (run.IsRunning)
        {
            prefix = Spinners.Create(16);
        }
        else
        {
            var icon = Gtk.Image.NewFromGicon(LinuxIcons.ForStatus(run.Icon));
            icon.AddCssClass(Tint(run.Icon));
            A11y.Hidden(icon);
            prefix = icon;
        }

        prefix.SetValign(Gtk.Align.Start);
        prefix.SetMarginTop(2);

        var title = Gtk.Label.New(run.Title);
        title.AddCssClass("heading");
        title.SetWrap(true);
        title.SetXalign(0);
        var detail = Gtk.Label.New(run.Detail);
        detail.AddCssClass("dim-label");
        detail.SetWrap(true);
        detail.SetWrapMode(Pango.WrapMode.WordChar);
        detail.SetSelectable(true);
        detail.SetXalign(0);
        var text = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        text.SetHexpand(true);
        text.Append(title);
        text.Append(detail);
        if (run.HasSupportLog)
        {
            var save = Gtk.Button.NewWithLabel(Text.HistorySaveSupportLog);
            save.AddCssClass("flat");
            bindings.Command(save, history.SaveSupportLogCommand, () => run.SupportLog);
            var support = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
            support.Append(save);
            if (SupportCode(run) is { } supportCode)
            {
                var code = Gtk.Label.New(supportCode);
                code.AddCssClass("dim-label");
                code.AddCssClass("caption");
                code.SetSelectable(true);
                code.SetWrap(true);
                code.SetWrapMode(Pango.WrapMode.WordChar);
                code.SetXalign(0);
                save.SetValign(Gtk.Align.Center);
                support.Append(code);
            }

            text.Append(support);
        }

        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        box.SetMarginTop(10);
        box.SetMarginBottom(10);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        box.Append(prefix);
        box.Append(text);
        var row = Gtk.ListBoxRow.New();
        row.SetActivatable(false);
        row.SetFocusable(false);
        row.SetChild(box);
        return row;
    }
}
