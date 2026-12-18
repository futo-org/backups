using System.Text.RegularExpressions;
using System.Xml.Linq;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed partial class ResourcesTests
{
    private const string Root = "/org/futo/Backups/";

    [Fact]
    public void TheResourceBundleHasTheStylesheetMetainfoAndBundledIcons()
    {
        var files = Resources.All();

        Assert.Contains(Root + "style.css", files);
        Assert.Contains(Root + "org.futo.Backups.metainfo.xml", files);
        Assert.Contains(Root + "icons/scalable/actions/futo-backups-overview-symbolic.svg", files);
    }

    [Fact]
    public void TheResourceBundleShipsNoShortcutsUiForGtkToRegisterOnItsOwn()
    {
        var files = Resources.All();

        Assert.DoesNotContain(files, file => file.EndsWith("shortcuts-dialog.ui", StringComparison.Ordinal) || file.EndsWith("gtk/help-overlay.ui", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("style.css")]
    [InlineData("secondary-text.css")]
    public void TheStylesheetsUseOnlyNamedColours(string stylesheet)
    {
        var css = Resources.Text(Root + stylesheet);

        Assert.DoesNotMatch(ColourLiteral(), css);
        Assert.DoesNotMatch(FontSize(), css);
    }

    [Fact]
    public void SecondaryTextIsRaisedToWcagAaWhereTheThemeDimsItAndLeftAloneWhereTheThemeDoesNot()
    {
        var css = Resources.Text(TextContrast.Stylesheet);

        Assert.Equal(Root + "secondary-text.css", TextContrast.Stylesheet);
        Assert.Matches(@"\.dim-label,\s*\.dimmed,\s*row label\.subtitle,[^{]*\{\s*opacity: 0\.7;", css);
        Assert.Matches(@"\.navigation-sidebar > row \.dim-label\s*\{\s*opacity: 0\.75;", css);
        foreach (var state in new[] { "row.entry:disabled", "row.entry.error", "row.entry.warning", "row.entry.success", "row.spin.error", "row.spin.warning", "row.spin.success" })
        {
            Assert.Contains(state + " .subtitle", css, StringComparison.Ordinal);
            Assert.Contains(state + " .dim-label", css, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void ADesktopEntryThatAsksForDBusActivationShipsTheServiceThatStartsTheApp()
    {
        var entry = KeyFile.Read(Data(LinuxApp.Id + ".desktop"), "Desktop Entry");
        if (entry.GetValueOrDefault("DBusActivatable") != "true") return;

        var service = Data(LinuxApp.Id + ".service");
        Assert.True(File.Exists(service), "DBusActivatable=true needs data/" + LinuxApp.Id + ".service, or launchers cannot start the app");
        var values = KeyFile.Read(service, "D-BUS Service");
        Assert.Equal(LinuxApp.Id, values["Name"]);
        Assert.StartsWith("/", values["Exec"], StringComparison.Ordinal);
        Assert.EndsWith(" --gapplication-service", values["Exec"], StringComparison.Ordinal);
    }

    [Fact]
    public void OpenSoftwareAsksForTheComponentTheMetainfoDeclaresWithItsCaseKept()
    {
        var metainfo = XDocument.Parse(Resources.Text(Root + "org.futo.Backups.metainfo.xml"));
        var id = metainfo.Root!.Element("id")!.Value;

        Assert.Equal(GtkBrowser.SoftwareCentre, "appstream:" + id);
    }

    private static string Data(string name) => Path.Combine(AppContext.BaseDirectory, "data", name);

    [GeneratedRegex(@"#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|:\s*(white|black|red|green|blue|gray|grey)\b")]
    private static partial Regex ColourLiteral();

    [GeneratedRegex(@"font-size|font-family")]
    private static partial Regex FontSize();
}

internal static class KeyFile
{
    public static Dictionary<string, string> Read(string path, string group)
    {
        var values = new Dictionary<string, string>();
        var inGroup = false;
        foreach (var line in File.ReadLines(path).Select(line => line.Trim()))
        {
            if (line.StartsWith('['))
            {
                inGroup = line == $"[{group}]";
            }
            else if (inGroup && line.IndexOf('=', StringComparison.Ordinal) is > 0 and var equals)
            {
                values[line[..equals]] = line[(equals + 1)..];
            }
        }

        return values;
    }
}

internal static class Resources
{
    private static readonly Lazy<Gio.Resource> Bundle = new(() =>
    {
        using var stream = typeof(LinuxApp).Assembly.GetManifestResourceStream(LinuxApp.GResourceName)!;
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return Gio.Resource.NewFromData(GLib.Bytes.New(buffer.ToArray()));
    });

    public static IReadOnlyList<string> All() => Walk("/org/futo/Backups/").ToList();

    public static IEnumerable<string> Bundled() => All().Where(file => file.Contains("/icons/", StringComparison.Ordinal)).Select(Path.GetFileName)!;

    public static string Text(string path)
    {
        var bytes = Bundle.Value.LookupData(path, Gio.ResourceLookupFlags.None);
        return System.Text.Encoding.UTF8.GetString(bytes.GetRegionSpan<byte>(0, bytes.GetSize()));
    }

    private static IEnumerable<string> Walk(string directory)
    {
        foreach (var child in Bundle.Value.EnumerateChildren(directory, Gio.ResourceLookupFlags.None))
        {
            if (child.EndsWith('/'))
            {
                foreach (var file in Walk(directory + child))
                {
                    yield return file;
                }
            }
            else
            {
                yield return directory + child;
            }
        }
    }
}
