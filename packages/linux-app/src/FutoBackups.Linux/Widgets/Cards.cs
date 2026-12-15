using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public static class Cards
{
    public const int TighteningThreshold = 600;

    public static (Gtk.Revealer Root, Gtk.Box Card) Inline(int maxWidth, int top, int bottom, string accessibleName)
    {
        var card = Gtk.Box.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Group)]);
        card.SetOrientation(Gtk.Orientation.Vertical);
        card.SetSpacing(8);
        card.AddCssClass("card");
        card.AddCssClass("inline-card");
        A11y.Label(card, accessibleName);
        var clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(maxWidth);
        clamp.SetTighteningThreshold(TighteningThreshold);
        clamp.SetUnit(Adw.LengthUnit.Sp);
        clamp.SetMarginStart(12);
        clamp.SetMarginEnd(12);
        clamp.SetMarginTop(top);
        clamp.SetMarginBottom(bottom);
        clamp.SetChild(card);
        var revealer = Gtk.Revealer.New();
        revealer.SetTransitionType(Gtk.RevealerTransitionType.SlideDown);
        revealer.SetChild(clamp);
        return (revealer, card);
    }

    public static Gtk.Box Heading(string text, bool wrap)
    {
        var icon = LinuxIcons.Image(LinuxIcons.Error);
        icon.AddCssClass("error");
        A11y.Hidden(icon);
        var label = Gtk.Label.New(text);
        label.AddCssClass("heading");
        label.SetXalign(0);
        label.SetWrap(wrap);
        var row = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        row.Append(icon);
        row.Append(label);
        return row;
    }

    public static Gtk.Label Message()
    {
        var label = Gtk.Label.New(null);
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        label.SetSelectable(true);
        label.SetXalign(0);
        return label;
    }

    public static Gtk.Box Buttons()
    {
        var buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        buttons.SetHalign(Gtk.Align.End);
        return buttons;
    }
}
