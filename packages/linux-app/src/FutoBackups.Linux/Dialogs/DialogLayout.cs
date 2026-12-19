using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Dialogs;

public static class DialogLayout
{
    public static Gtk.Box Content()
    {
        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        content.SetMarginTop(24);
        content.SetMarginBottom(24);
        content.SetMarginStart(24);
        content.SetMarginEnd(24);
        return content;
    }

    public static Gtk.ScrolledWindow Scrolling(Gtk.Widget child)
    {
        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetVexpand(true);
        scroller.SetChild(child);
        return scroller;
    }

    public static Gtk.Label Paragraph(string? text, params string[] cssClasses)
    {
        var label = Gtk.Label.New(text);
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        label.SetXalign(0);
        foreach (var cssClass in cssClasses)
        {
            label.AddCssClass(cssClass);
        }

        return label;
    }

    public static Gtk.ListBox CheckRow(string title, string name, out Gtk.CheckButton check)
    {
        check = Gtk.CheckButton.New();
        check.SetName(name);
        A11y.Label(check, title);
        check.SetValign(Gtk.Align.Center);
        var row = Rows.Action(title);
        row.AddPrefix(check);
        row.SetActivatableWidget(check);
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.Append(row);
        return list;
    }

    public static Gtk.Box Working(Gtk.Label label, int size)
    {
        var spinner = Spinners.Create(size);
        spinner.SetValign(Gtk.Align.Center);
        var working = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        working.Append(spinner);
        working.Append(label);
        return working;
    }

    public static Adw.HeaderBar Header(Adw.WindowTitle title, Gtk.Widget start, Gtk.Widget end)
    {
        var header = Adw.HeaderBar.New();
        header.SetShowStartTitleButtons(false);
        header.SetShowEndTitleButtons(false);
        header.SetTitleWidget(title);
        header.PackStart(start);
        header.PackEnd(end);
        return header;
    }

    public static Gtk.Button HeaderButton(string? label, params string[] cssClasses)
    {
        var button = Gtk.Button.NewWithLabel(label ?? string.Empty);
        button.SetValign(Gtk.Align.Center);
        foreach (var cssClass in cssClasses)
        {
            button.AddCssClass(cssClass);
        }

        return button;
    }

    public static void ShowLabel(Gtk.Button button, string text)
    {
        button.SetLabel(text);
        button.SetVisible(text.Length > 0);
    }

    private const string SheetCondition = "max-width: 450sp";

    public static Gtk.Label Heading(string? text)
    {
        var heading = Gtk.Label.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Heading)]);
        heading.SetText(text ?? string.Empty);
        heading.AddCssClass("title-3");
        heading.SetWrap(true);
        heading.SetXalign(0);
        heading.SetVisible(false);
        return heading;
    }

    public static void WhenNarrow(Adw.Dialog dialog, Bindings bindings, Action<bool> apply)
    {
        var breakpoint = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse(SheetCondition));
        bindings.Signal<Adw.Breakpoint>(handler => breakpoint.OnApply += handler, handler => breakpoint.OnApply -= handler, (_, _) => apply(true));
        bindings.Signal<Adw.Breakpoint>(handler => breakpoint.OnUnapply += handler, handler => breakpoint.OnUnapply -= handler, (_, _) => apply(false));
        dialog.AddBreakpoint(breakpoint);
        apply(false);
    }

    public static void KeepFocusInside(Adw.Dialog dialog, params Gtk.Widget[] candidates) =>
        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT_IDLE, Guard.Source(() =>
        {
            if (dialog.GetRoot() is Gtk.Window window && window.GetFocus()?.IsAncestor(dialog) != true)
            {
                candidates.FirstOrDefault(candidate => candidate.GetMapped() && candidate.IsSensitive())?.GrabFocus();
            }

            return false;
        }));

    public static void CloseAttempted(Bindings bindings, Adw.Dialog dialog, Action attempted) =>
        bindings.Signal<Adw.Dialog>(handler => dialog.OnCloseAttempt += handler, handler => dialog.OnCloseAttempt -= handler, (_, _) => attempted());
}
