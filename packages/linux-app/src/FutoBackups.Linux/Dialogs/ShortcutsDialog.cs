using System.Text;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Dialogs;

public static class ShortcutsDialog
{
    public static IReadOnlyList<(string Title, string Accelerator)> Items =>
    [
        (Text.CommonBackUpNow, "<ctrl>b"),
        (Text.SettingsTitle, "<ctrl>comma"),
        (Text.CommonMainMenu, "F10"),
        (Text.CommonKeyboardShortcuts, "<ctrl>question"),
        (Text.CommonAppHelp, "F1"),
        (Text.CommonCloseWindow, "<ctrl>w"),
        (Text.FlowQuit, "<ctrl>q"),
        (Text.CommonBack, "<alt>Left"),
        (Text.HistoryRefresh, "F5"),
        (Text.FoldersSearch, "<ctrl>f"),
        (Text.CommonRemove, "Delete"),
        (Text.CommonCancel, "Escape"),
    ];

    public static void Present(LinuxDialogs dialogs)
    {
        if (Versions.Adw(8))
        {
            var dialog = Adw.ShortcutsDialog.New();
            var section = Adw.ShortcutsSection.New(null);
            foreach (var (title, accelerator) in Items)
            {
                section.Add(Adw.ShortcutsItem.New(title, accelerator));
            }

            dialog.Add(section);
            dialogs.Present(dialog);
            return;
        }

        using var builder = Gtk.Builder.NewFromString(WindowXml(), -1);
        dialogs.PresentWindow((Gtk.Window)builder.GetObject("shortcuts")!);
    }

    public static string WindowXml()
    {
        var xml = new StringBuilder("<interface><object class='GtkShortcutsWindow' id='shortcuts'><child><object class='GtkShortcutsSection'><property name='section-name'>shortcuts</property><child><object class='GtkShortcutsGroup'>");
        foreach (var (title, accelerator) in Items)
        {
            xml.Append("<child><object class='GtkShortcutsShortcut'><property name='title'>").Append(Markup.Plain(title))
                .Append("</property><property name='accelerator'>").Append(Markup.Plain(accelerator)).Append("</property></object></child>");
        }

        return xml.Append("</object></child></object></child></object></interface>").ToString();
    }
}
