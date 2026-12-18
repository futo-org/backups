namespace FutoBackups.Linux.Binding;

public static class Markup
{
    public static string Plain(string? text) => string.IsNullOrEmpty(text) ? string.Empty : GLib.Functions.MarkupEscapeText(text, -1);
}
