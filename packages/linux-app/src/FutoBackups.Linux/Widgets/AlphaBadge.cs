using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public static class AlphaBadge
{
    public static Gtk.Label Create()
    {
        var badge = Gtk.Label.New(Text.CommonAlpha);
        badge.AddCssClass("caption-heading");
        badge.AddCssClass("alpha-badge");
        badge.SetValign(Gtk.Align.Center);
        badge.SetTooltipText(Text.CommonAlphaTooltip);
        A11y.Description(badge, Text.CommonAlphaTooltip);
        return badge;
    }
}
