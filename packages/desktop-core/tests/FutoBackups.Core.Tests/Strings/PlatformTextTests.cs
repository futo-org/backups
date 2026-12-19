using System.Globalization;
using System.Resources;
using System.Runtime.Loader;
using System.Text.RegularExpressions;
using System.Xml.Linq;

using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Tests.Strings;

public partial class PlatformTextTests
{
    private static readonly string StringsFolder = Path.Combine(AppContext.BaseDirectory, "Strings");

    [GeneratedRegex(@"\bPCs?\b|Windows|File Explorer|system tray|taskbar|Hello|Credential Manager|Recycle Bin|OneDrive|iCloud|Dropbox|Google Drive|Start menu|%APPDATA%|\.exe\b|Always keep on this device|user folder|Restart Now|installs the next time|update itself", RegexOptions.IgnoreCase)]
    private static partial Regex WindowsNoun();

    // The Linux app never offers an update mid-backup, so it never shows this string.
    private static readonly HashSet<string> UnusedOnLinux = ["UpdatesReadyDuringBackup"];

    [GeneratedRegex(@"\{\d+(?:,\s*-?\d+\s*)?(?::[^{}]*)?\}")]
    private static partial Regex Placeholder();

    private static Dictionary<string, string> Values(string file) =>
        XDocument.Load(Path.Combine(StringsFolder, file)).Root!.Elements("data").ToDictionary(data => (string)data.Attribute("name")!, data => (string)data.Element("value")!);

    private static Dictionary<string, string> Linux()
    {
        var merged = Values("Text.resx");
        foreach (var (name, value) in Values("Text.Linux.resx"))
        {
            merged[name] = value;
        }

        return merged;
    }

    [Fact]
    public void EveryStringThatNamesAWindowsThingHasALinuxOverride()
    {
        var overridden = Values("Text.Linux.resx");

        var missing = Values("Text.resx").Where(entry => WindowsNoun().IsMatch(entry.Value) && !UnusedOnLinux.Contains(entry.Key) && !overridden.ContainsKey(entry.Key));

        Assert.Empty(missing.Select(entry => $"{entry.Key}: {entry.Value}"));
    }

    [Fact]
    public void NoLinuxStringNamesAWindowsThing() =>
        Assert.Empty(Linux().Where(entry => WindowsNoun().IsMatch(entry.Value) && !UnusedOnLinux.Contains(entry.Key)).Select(entry => $"{entry.Key}: {entry.Value}"));

    [Fact]
    public void ALinuxStringKeepsThePlaceholdersOfTheStringItReplaces()
    {
        var windows = Values("Text.resx");

        var changed = Values("Text.Linux.resx").Where(entry =>
            !Placeholder().Matches(entry.Value).Select(match => match.Value).Order().SequenceEqual(Placeholder().Matches(windows[entry.Key]).Select(match => match.Value).Order()));

        Assert.Empty(changed.Select(entry => entry.Key));
    }

    [Fact]
    public void LinuxOverridesOnlyKeysTheWindowsTextDefines() =>
        Assert.Empty(Values("Text.Linux.resx").Keys.Except(Values("Text.resx").Keys));

    [Fact]
    public void TheWindowsBuildShowsTheWindowsTextUnchanged()
    {
        var shown = Values("Text.resx").Where(entry => Text.ResourceManager.GetString(entry.Key, CultureInfo.InvariantCulture) != entry.Value);

        Assert.Empty(shown.Select(entry => entry.Key));
        Assert.Equal("This PC", Text.FlowThisPc);
    }

    [Fact]
    public void TheLinuxBuildShowsTheLinuxText()
    {
        var context = new AssemblyLoadContext(nameof(TheLinuxBuildShowsTheLinuxText), isCollectible: true);
        try
        {
            var core = context.LoadFromAssemblyPath(Path.Combine(AppContext.BaseDirectory, "Linux", "FutoBackups.Core.dll"));
            var text = new ResourceManager(typeof(Text).FullName!, core);

            var shown = Linux().Where(entry => text.GetString(entry.Key, CultureInfo.InvariantCulture) != entry.Value);

            Assert.Empty(shown.Select(entry => entry.Key));
            Assert.Equal("This computer", text.GetString(nameof(Text.FlowThisPc), CultureInfo.InvariantCulture));
        }
        finally
        {
            context.Unload();
        }
    }
}
