using System.Collections;
using System.Globalization;
using System.Resources;
using System.Text.RegularExpressions;

using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Tests;

public sealed partial class TextTests
{
    // The Linux app never offers an update in the middle of a backup, so it never shows this one.
    private static readonly HashSet<string> NeverShownOnLinux = ["UpdatesReadyDuringBackup"];

    [GeneratedRegex(@"\bPCs?\b|Windows|File Explorer|Recycle Bin|Credential Manager|OneDrive|system tray|user folder|Restart Now|installs the next time|update itself")]
    private static partial Regex WindowsNoun();

    [Fact]
    public void TheLinuxBuildOfCoreNamesNoWindowsThing()
    {
        var strings = Text.ResourceManager.GetResourceSet(CultureInfo.InvariantCulture, true, true)!.Cast<DictionaryEntry>();

        var windows = strings.Where(entry => entry.Value is string value && WindowsNoun().IsMatch(value) && !NeverShownOnLinux.Contains((string)entry.Key));

        Assert.Empty(windows.Select(entry => $"{entry.Key}: {entry.Value}"));
    }

    [Fact]
    public void TheLinuxBuildOfCoreUsesTheLinuxWording()
    {
        Assert.Equal("This Linux app is in alpha", Text.CommonAlphaTooltip);
        Assert.Equal("Show in File Manager", Text.CommonShowInFileExplorer);
    }
}
