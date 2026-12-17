using System.Xml.Linq;

using FutoBackups.Linux.Dialogs;

namespace FutoBackups.Linux.Tests;

public sealed class ShortcutsDialogTests
{
    [Fact]
    public void TheFallbackWindowListsEveryShortcutWithEscapedText()
    {
        GLib.Module.Initialize();
        var shortcuts = XDocument.Parse(ShortcutsDialog.WindowXml()).Descendants("object").Where(element => (string?)element.Attribute("class") == "GtkShortcutsShortcut").ToList();

        Assert.Equal(ShortcutsDialog.Items.Count, shortcuts.Count);
        Assert.Equal(ShortcutsDialog.Items.Select(item => item.Accelerator), shortcuts.Select(Property("accelerator")));
        Assert.Equal(ShortcutsDialog.Items.Select(item => item.Title), shortcuts.Select(Property("title")));
    }

    private static Func<XElement, string> Property(string name) =>
        element => element.Elements("property").Single(property => (string?)property.Attribute("name") == name).Value;
}
