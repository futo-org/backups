using System.Reflection;

using FutoBackups.Core.Status;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class LinuxIconsTests
{
    private const string Home = "/home/sam";

    public static TheoryData<string[]> Themes => new() { new[] { "Adwaita-46" }, new[] { "Yaru-24.04.2", "Adwaita-46" } };

    [Theory]
    [MemberData(nameof(Themes))]
    public void EveryIconResolvesInTheThemesUbuntuShipsAndWhatTheyInherit(string[] chain)
    {
        var names = chain.SelectMany(theme => File.ReadAllLines(Path.Combine(AppContext.BaseDirectory, "Fixtures", "icons", theme + ".txt"))).ToHashSet(StringComparer.Ordinal);
        var bundled = Resources.Bundled().Select(Path.GetFileNameWithoutExtension).ToHashSet(StringComparer.Ordinal);

        var missing = LinuxIcons.All.Where(list => !list.Any(name => names.Contains(name) || bundled.Contains(name))).Select(list => string.Join(", ", list));

        Assert.Empty(missing);
    }

    [Fact]
    public void EveryIconListIsInTheInventoryTheThemeChecksCover()
    {
        var inventory = LinuxIcons.All;
        var lists = typeof(LinuxIcons).GetFields(BindingFlags.Public | BindingFlags.Static).Where(field => field.FieldType == typeof(string[]));

        var missing = lists.Where(field => !inventory.Any(list => ReferenceEquals(list, field.GetValue(null)))).Select(field => field.Name);

        Assert.Empty(missing);
    }

    [Fact]
    public void BundledIconsComeLastSoThemesCanReplaceThem()
    {
        foreach (var list in LinuxIcons.All.Where(list => list.Length > 1))
        {
            var bundled = list.Select((name, index) => (name, index)).Where(entry => entry.name.StartsWith("futo-backups-", StringComparison.Ordinal)).ToList();
            Assert.All(bundled, entry => Assert.Equal(list.Length - 1, entry.index));
        }
    }

    [Fact]
    public void EveryStatusHasAnIcon() =>
        Assert.All(Enum.GetValues<StatusIcon>(), icon => Assert.NotEmpty(LinuxIcons.StatusNames(icon)));

    [Theory]
    [InlineData(Home, "user-home-symbolic")]
    [InlineData(Home + "/", "user-home-symbolic")]
    [InlineData("/", "drive-harddisk-symbolic")]
    [InlineData(Home + "/Dokumente", "folder-documents-symbolic")]
    [InlineData(Home + "/Documents", "folder-symbolic")]
    [InlineData(Home + "/Pictures", "folder-pictures-symbolic")]
    [InlineData(Home + "/Downloads", "folder-download-symbolic")]
    [InlineData(Home + "/Desktop", "user-desktop-symbolic")]
    [InlineData(Home + "/Public", "folder-publicshare-symbolic")]
    [InlineData(Home + "/Templates", "folder-templates-symbolic")]
    [InlineData(Home + "/pictures", "folder-symbolic")]
    [InlineData("/mnt/photos", "folder-symbolic")]
    public void FoldersUseTheIconOfTheirXdgUserDirectory(string path, string expected)
    {
        var directories = UserDirectories.Parse(Home, "XDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\n");

        Assert.Equal(expected, LinuxIcons.FolderName(path, Home, directories));
    }
}
