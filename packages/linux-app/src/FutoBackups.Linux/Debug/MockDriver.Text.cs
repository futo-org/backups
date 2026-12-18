using System.Globalization;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver
{
    private readonly List<Gtk.Label> reportedText = [];

    private void ReportSecondaryText(string path)
    {
        reportedText.Clear();
        if (services.Host.Window is not { } shown) return;
        var scale = shown.GetScaleFactor();
        var lines = new List<string>();
        foreach (var label in FindAll<Gtk.Label>(shown).Where(label => label.GetMapped() && IsSecondary(label) && label.GetText().Trim().Length > 0 && InView(label)))
        {
            if (!label.ComputeBounds(shown, out var bounds)) continue;
            reportedText.Add(label);
            lines.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"{(int)Math.Floor(bounds.GetX() * scale)} {(int)Math.Floor(bounds.GetY() * scale)} {(int)Math.Ceiling(bounds.GetWidth() * scale)} {(int)Math.Ceiling(bounds.GetHeight() * scale)} {string.Join(',', label.GetCssClasses())} {label.GetText().ReplaceLineEndings(" ")}"));
        }

        File.WriteAllLines(path, lines);
    }

    private void HideReportedText(bool hidden)
    {
        foreach (var label in reportedText)
        {
            label.SetOpacity(hidden ? 0 : 1);
        }
    }

    private static bool IsSecondary(Gtk.Label label) =>
        label.HasCssClass("dim-label") || label.HasCssClass("dimmed") || (label.HasCssClass("subtitle") && label.GetAncestor(Gtk.ListBoxRow.GetGType()) is not null);

    private static bool InView(Gtk.Label label)
    {
        if (label.GetAncestor(Gtk.ScrolledWindow.GetGType()) is not Gtk.ScrolledWindow scroller) return true;
        return label.ComputeBounds(scroller, out var bounds) && bounds.GetX() >= 0 && bounds.GetY() >= 0 && bounds.GetX() + bounds.GetWidth() <= scroller.GetWidth() && bounds.GetY() + bounds.GetHeight() <= scroller.GetHeight();
    }
}
