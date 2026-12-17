using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public static class Rows
{
    public static Adw.ActionRow Action(string title, string? subtitle = null)
    {
        var row = Adw.ActionRow.New();
        Plain(row, title);
        row.SetSubtitleLines(0);
        if (subtitle is not null)
        {
            row.SetSubtitle(subtitle);
        }

        return row;
    }

    public static Adw.SwitchRow Switch(string title, string? subtitle = null)
    {
        var row = Adw.SwitchRow.New();
        Plain(row, title);
        row.SetSubtitleLines(0);
        if (subtitle is not null)
        {
            row.SetSubtitle(subtitle);
        }

        return row;
    }

    public static Adw.ComboRow Combo(string title, string? subtitle, Gtk.StringList model)
    {
        var row = Adw.ComboRow.New();
        Plain(row, title);
        row.SetSubtitleLines(0);
        if (subtitle is not null)
        {
            row.SetSubtitle(subtitle);
        }

        row.SetModel(model);
        return row;
    }

    public static Adw.ExpanderRow Expander(string title, string? subtitle = null)
    {
        var row = Adw.ExpanderRow.New();
        row.SetTitle(title);
        row.SetUseMarkup(false);
        row.SetTitleLines(0);
        row.SetSubtitleLines(0);
        if (subtitle is not null)
        {
            row.SetSubtitle(subtitle);
        }

        return row;
    }

    public static Adw.EntryRow Entry(string title)
    {
        var row = Adw.EntryRow.New();
        row.SetTitle(title);
        row.SetUseMarkup(false);
        return row;
    }

    public static MessageRow Error() => new(["error", "caption"], Gtk.AccessibleAnnouncementPriority.High);

    public static MessageRow Notice() => new(["dim-label", "caption"], Gtk.AccessibleAnnouncementPriority.Medium);

    private static void Plain(Adw.ActionRow row, string title)
    {
        row.SetTitle(title);
        row.SetUseMarkup(false);
        row.SetTitleLines(0);
    }
}

public sealed class MessageRow
{
    private readonly Gtk.Label label;
    private readonly Gtk.AccessibleAnnouncementPriority priority;

    public MessageRow(string[] cssClasses, Gtk.AccessibleAnnouncementPriority priority)
    {
        this.priority = priority;
        label = Gtk.Label.New(null);
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        label.SetXalign(0);
        label.SetSelectable(true);
        label.SetMarginTop(6);
        label.SetMarginBottom(6);
        label.SetMarginStart(12);
        label.SetMarginEnd(12);
        foreach (var cssClass in cssClasses)
        {
            label.AddCssClass(cssClass);
        }

        Row = Adw.PreferencesRow.New();
        Row.SetActivatable(false);
        Row.SetFocusable(false);
        Row.SetChild(label);
    }

    public Adw.PreferencesRow Row { get; }

    public void Set(string text)
    {
        label.SetText(text);
        Row.SetVisible(text.Length > 0);
        A11y.Announce(label, text, priority);
    }
}
