using FutoBackups.Core.State;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.State;

public class ExclusionsTests
{
    private const string Home = @"C:\Users\test";
    private const string UnixHome = "/home/test";

    private static readonly PathStyle Windows = PathStyle.Windows;

    [Fact]
    public void DefaultsExpandTheHomeFolder()
    {
        var defaults = Exclusions.Defaults(Home, DesktopPlatform.Windows);
        Assert.Contains(@"C:\Users\test\AppData\Local\Temp", defaults);
        Assert.Contains(@"**\node_modules", defaults);
        Assert.True(Exclusions.IsDefault(@"C:\Users\test\AppData\Local\CrashDumps", Home, DesktopPlatform.Windows));
        Assert.True(Exclusions.IsDefault(@"c:\users\test\appdata\local\crashdumps", Home, DesktopPlatform.Windows));
        Assert.False(Exclusions.IsDefault(@"C:\Users\test\Videos", Home, DesktopPlatform.Windows));
    }

    [Fact]
    public void LinuxDefaultsExpandTheHomeFolderAndMatchCase()
    {
        var defaults = Exclusions.Defaults(UnixHome, DesktopPlatform.Linux);
        Assert.Contains("/home/test/.cache", defaults);
        Assert.Contains("/home/test/.var/app/*/cache", defaults);
        Assert.Contains("**/node_modules", defaults);
        Assert.DoesNotContain("/home/test/.var/app", defaults);
        Assert.True(Exclusions.IsDefault("/home/test/.local/share/Trash", UnixHome, DesktopPlatform.Linux));
        Assert.False(Exclusions.IsDefault("/home/test/.local/share/trash", UnixHome, DesktopPlatform.Linux));
    }

    [Fact]
    public void LinuxDefaultsTreatTheHomeFolderLiterally()
    {
        const string home = @"/home/a\b";
        var defaults = Exclusions.Defaults(home, DesktopPlatform.Linux);
        Assert.Contains(@"/home/a[\\]b/.cache", defaults);
        Assert.Contains(@"/home/a[\\]b/.var/app/*/cache", defaults);
        Assert.True(Exclusions.IsDefault(@"/home/a[\\]b/.cache", home, DesktopPlatform.Linux));
        Assert.True(Exclusions.IsExcluded(@"/home/a\b/.cache/x", defaults, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded("/home/ab/.cache/x", defaults, PathStyle.Unix));
        Assert.Equal("~/.cache", Exclusions.Label(@"/home/a[\\]b/.cache", home, PathStyle.Unix));
    }

    [Fact]
    public void LinuxDefaultsDoNotWidenAWildcardHomeFolder()
    {
        var defaults = Exclusions.Defaults("/home/a*?[1]", DesktopPlatform.Linux);
        Assert.Contains("/home/a[*][?][[]1]/.cache", defaults);
        Assert.True(Exclusions.IsExcluded("/home/a*?[1]/.cache", defaults, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded("/home/alice1/.cache", defaults, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded("/home/aXY1/.cache", defaults, PathStyle.Unix));
    }

    [Fact]
    public void PickedPathsWithBracketsMatchOnlyTheLiteralPath()
    {
        var pattern = Exclusions.PatternForPath(@"C:\Users\test\Old [2019]", Windows);
        Assert.Equal(@"C:\Users\test\Old [[]2019]", pattern);
        Assert.True(ExcludePattern.Parse(pattern, Windows)!.Matches(@"C:\Users\test\Old [2019]\a.txt"));
        Assert.False(ExcludePattern.Parse(pattern, Windows)!.Matches(@"C:\Users\test\Old 2"));
    }

    [Fact]
    public void PickedUnixPathsWithGlobCharactersMatchOnlyTheLiteralPath()
    {
        var pattern = Exclusions.PatternForPath(@"/home/test/what? [*] a\b", PathStyle.Unix);
        Assert.Equal(@"/home/test/what[?] [[][*]] a[\\]b", pattern);
        Assert.True(ExcludePattern.Parse(pattern, PathStyle.Unix)!.Matches(@"/home/test/what? [*] a\b/c.txt"));
        Assert.False(ExcludePattern.Parse(pattern, PathStyle.Unix)!.Matches(@"/home/test/whatX [*] a\b"));
        Assert.Equal(@"~/what? [*] a\b", Exclusions.Label(pattern, UnixHome, PathStyle.Unix));
    }

    [Theory]
    [InlineData("  *.iso  ", "*.iso")]
    [InlineData(@"~\Downloads\Old", @"C:\Users\test\Downloads\Old")]
    [InlineData(@"~\Downloads\Old\", @"C:\Users\test\Downloads\Old")]
    [InlineData("~", @"C:\Users\test")]
    [InlineData(@"**\build", @"**\build")]
    [InlineData(@"C:\", @"C:\")]
    public void TypedPatternsAreTrimmedAndExpandTheHomeFolder(string input, string expected) =>
        Assert.Equal(expected, Exclusions.NormalizedPattern(input, Home, Windows));

    [Theory]
    [InlineData("~/Downloads/Old/", "/home/test/Downloads/Old")]
    [InlineData("~", "/home/test")]
    [InlineData(@"~\Downloads", @"~\Downloads")]
    [InlineData("/", "/")]
    public void TypedUnixPatternsExpandOnlyASlashAfterTheTilde(string input, string expected) =>
        Assert.Equal(expected, Exclusions.NormalizedPattern(input, UnixHome, PathStyle.Unix));

    [Theory]
    [InlineData("~", @"/home/a[*][\\]b")]
    [InlineData("~/Downloads/*.iso", @"/home/a[*][\\]b/Downloads/*.iso")]
    [InlineData("~/Old/", @"/home/a[*][\\]b/Old")]
    public void TypedUnixPatternsEscapeOnlyTheHomeFolder(string input, string expected) =>
        Assert.Equal(expected, Exclusions.NormalizedPattern(input, @"/home/a*\b", PathStyle.Unix));

    [Fact]
    public void BlankPatternsAreRejected() => Assert.Null(Exclusions.NormalizedPattern("   ", Home, Windows));

    [Fact]
    public void AddingKeepsOrderAndRejectsDuplicates()
    {
        string[] start = [@"**\node_modules"];
        Assert.Equal([@"**\node_modules", "*.iso", @"**\build"], Exclusions.Adding(["*.iso", "*.iso", @"**\build"], start, Windows));
        Assert.Equal(ExclusionError.AlreadyExcluded, Assert.Throws<ExclusionException>(() => Exclusions.Adding([@"**\NODE_MODULES"], start, Windows)).Error);
        Assert.Equal(ExclusionError.Empty, Assert.Throws<ExclusionException>(() => Exclusions.Adding([], start, Windows)).Error);
    }

    [Fact]
    public void AddingOnUnixTreatsADifferentCaseAsANewPattern() =>
        Assert.Equal(["**/node_modules", "**/NODE_MODULES"], Exclusions.Adding(["**/NODE_MODULES"], ["**/node_modules"], PathStyle.Unix));

    [Fact]
    public void RestoringDefaultsPutsMissingOnesBackFirst()
    {
        string[] custom = ["*.iso", @"C:\Users\test\AppData\Local\Temp"];
        var restored = Exclusions.RestoringDefaults(custom, [@"C:\Users\test\Documents"], Home, DesktopPlatform.Windows);
        Assert.Equal(Exclusions.Defaults(Home, DesktopPlatform.Windows).Length + 1, restored.Count);
        Assert.Equal(custom, restored[^2..]);
    }

    [Fact]
    public void RestoringDefaultsLeavesOutADefaultThatWouldCoverAChosenFolder()
    {
        var restored = Exclusions.RestoringDefaults(["*.iso"], [@"C:\Users\test\AppData\Local\Temp\Keep", @"D:\Code\web\node_modules"], Home, DesktopPlatform.Windows);

        Assert.DoesNotContain(@"C:\Users\test\AppData\Local\Temp", restored);
        Assert.DoesNotContain(@"**\node_modules", restored);
        Assert.Contains(@"C:\Users\test\AppData\Local\CrashDumps", restored);
        Assert.Equal(Exclusions.Defaults(Home, DesktopPlatform.Windows).Length - 1, restored.Count);
    }

    [Fact]
    public void RestoringLinuxDefaultsLeavesOutADefaultThatWouldCoverAChosenFolder()
    {
        var restored = Exclusions.RestoringDefaults([], ["/home/test/.cache/thumbnails", "/home/test/Documents"], UnixHome, DesktopPlatform.Linux);

        Assert.DoesNotContain("/home/test/.cache", restored);
        Assert.Contains("/home/test/.local/share/Trash", restored);
        Assert.Equal(Exclusions.Defaults(UnixHome, DesktopPlatform.Linux).Length - 1, restored.Count);
    }

    [Theory]
    [InlineData(@"C:\Users\test", true)]
    [InlineData(@"C:\Users\test\Documents", true)]
    [InlineData(@"c:\users\TEST\documents", true)]
    [InlineData("Documents", true)]
    [InlineData("*", true)]
    [InlineData(@"C:\Users\*", true)]
    [InlineData(@"**\Taxes", true)]
    [InlineData("*.iso", false)]
    [InlineData(@"C:\Users\test\Documents\Taxes\2025", false)]
    [InlineData(@"C:\Users\test\Docs", false)]
    [InlineData(@"!C:\Users\test", false)]
    [InlineData(@"D:\Photos\*", true)]
    [InlineData(@"D:\Photos\**", true)]
    [InlineData(@"D:\Photos\[^:]*", true)]
    [InlineData(@"D:\Photos\*[^<>:]*", true)]
    [InlineData(@"D:\Photos\[^a]*", false)]
    [InlineData(@"D:\Photos\[a-z]*", false)]
    [InlineData(@"D:\Photos\[^:]?*", false)]
    [InlineData(@"D:\Photos\*.raw", false)]
    [InlineData(@"D:\Photos\?", false)]
    public void APatternCoversAChosenFolderWhenResticWouldExcludeTheFolderOrEverythingInIt(string pattern, bool expected) =>
        Assert.Equal(expected, Exclusions.CoversAnyFolder(pattern, [@"C:\Users\test\Documents\Taxes", @"D:\Photos"], Windows));

    [Theory]
    [InlineData("/home/test", true)]
    [InlineData("/home/test/Documents", true)]
    [InlineData("/home/test/documents", false)]
    [InlineData("Documents", true)]
    [InlineData("*", true)]
    [InlineData("/home/*", true)]
    [InlineData("**/Taxes", true)]
    [InlineData("*.iso", false)]
    [InlineData("/home/test/Documents/Taxes/2025", false)]
    [InlineData("!/home/test", false)]
    [InlineData("/srv/photos/*", true)]
    [InlineData("/srv/photos/?*", true)]
    [InlineData("/srv/photos/*?", true)]
    [InlineData("/srv/photos/?", false)]
    [InlineData("/srv/photos/??*", false)]
    [InlineData("/srv/photos/[*]", false)]
    [InlineData(@"/srv/photos/\*", false)]
    public void AUnixPatternCoversAChosenFolderOnlyWithTheSameCase(string pattern, bool expected) =>
        Assert.Equal(expected, Exclusions.CoversAnyFolder(pattern, ["/home/test/Documents/Taxes", "/srv/photos"], PathStyle.Unix));

    [Fact]
    public void SeveralDepthWildcardsCanCheckADeepFolderForCoverage()
    {
        var folder = "/home/" + string.Join('/', Enumerable.Repeat("photos", 200));

        Assert.False(Exclusions.CoversAnyFolder("/home/**/**/photos/**/**/**/missing/*", [folder], PathStyle.Unix));
        Assert.True(Exclusions.CoversAnyFolder("/home/**/**/photos/**/**/**/?*", [folder], PathStyle.Unix));
    }

    [Theory]
    [InlineData("/", true)]
    [InlineData("*", true)]
    [InlineData("**", true)]
    [InlineData("/*", true)]
    [InlineData("**/*", true)]
    [InlineData("?*", true)]
    [InlineData("*.iso", false)]
    [InlineData("?", false)]
    [InlineData("/home", false)]
    public void APatternCoversTheFileSystemRootWhenItWouldExcludeEverythingInIt(string pattern, bool expected) =>
        Assert.Equal(expected, Exclusions.CoversAnyFolder(pattern, ["/"], PathStyle.Unix));

    [Theory]
    [InlineData(new[] { @"C:\Users\test\Videos" }, true)]
    [InlineData(new[] { @"C:\Users\test\Videos", @"!C:\Users\test\Videos" }, false)]
    [InlineData(new[] { @"C:\Users\test\Videos", @"!C:\Users\test\Vid*" }, false)]
    [InlineData(new[] { @"!C:\Users\test\Videos", @"C:\Users\test\Videos" }, true)]
    [InlineData(new[] { @"C:\Users\test\Videos", @"!C:\Users\test\Music" }, true)]
    [InlineData(new[] { @"C:\Users\test\Vid*", @"!C:\Users\test\Videos" }, false)]
    [InlineData(new[] { @"C:\Users\test" }, true)]
    [InlineData(new[] { "Videos" }, true)]
    [InlineData(new[] { @"C:\Users\test\Music" }, false)]
    [InlineData(new string[0], false)]
    public void TheLastMatchingPatternDecidesAsInRestic(string[] excludes, bool expected) =>
        Assert.Equal(expected, Exclusions.IsExcluded(@"C:\Users\test\Videos", excludes, Windows));

    [Theory]
    [InlineData(new[] { "/home/test/Videos" }, true)]
    [InlineData(new[] { "/home/test/videos" }, false)]
    [InlineData(new[] { "/home/test/Videos", "!/home/test/Vid*" }, false)]
    [InlineData(new[] { "Videos" }, true)]
    public void UnixExclusionsMatchCase(string[] excludes, bool expected) =>
        Assert.Equal(expected, Exclusions.IsExcluded("/home/test/Videos", excludes, PathStyle.Unix));

    [Fact]
    public void PathsThatMustAlwaysBeExcludedComeAfterEveryPatternTheUserChose()
    {
        Assert.Equal(
            [@"!C:\Users\test\App\keep.json", "*.iso", @"C:\Users\test\App", @"D:\Old [[]1]"],
            Exclusions.EndingWith([@"C:\Users\test\App", @"D:\Old [1]", @"c:\users\test\app"], [@"c:\users\test\app", @"!C:\Users\test\App\keep.json", "*.iso"], Windows));
        Assert.Equal(["*.iso", @"/home/a[*]b"], Exclusions.EndingWith(["/home/a*b"], ["*.iso"], PathStyle.Unix));
        Assert.Equal(["*.iso"], Exclusions.EndingWith([], ["*.iso"], PathStyle.Unix));
    }

    [Fact]
    public void ExcludingMovesAnOverriddenPathAfterItsNegation()
    {
        Assert.Equal(
            [@"!C:\Users\test\Vid*", "*.iso", @"C:\Users\test\Videos"],
            Exclusions.Excluding([@"C:\Users\test\Videos"], [@"C:\Users\test\Videos", @"!C:\Users\test\Vid*", "*.iso"], Windows));
        Assert.Equal([@"C:\Users\test\Vid*"], Exclusions.Excluding([@"C:\Users\test\Videos"], [@"C:\Users\test\Vid*"], Windows));
    }

    [Theory]
    [InlineData(@"C:\Users\test\Documents", new[] { @"C:\Users\test\Documents" }, true)]
    [InlineData(@"C:\Users\test\Documents", new[] { @"C:\Users\test\Documents\Taxes" }, true)]
    [InlineData(@"C:\", new[] { @"C:\Users\test" }, true)]
    [InlineData(@"C:\Users\test\Old [1]", new[] { @"C:\Users\test\Old [1]\Photos" }, true)]
    [InlineData(@"C:\Users\test\Documents\a.txt", new[] { @"C:\Users\test\Documents" }, false)]
    [InlineData(@"C:\Users\test\Doc", new[] { @"C:\Users\test\Documents" }, false)]
    [InlineData(@"C:\Users\test\Documents", new string[0], false)]
    public void ExcludingAPathIsRefusedWhenItWouldCoverAChosenFolder(string path, string[] folders, bool expected) =>
        Assert.Equal(expected, Exclusions.WouldExcludeAnyFolder(path, folders, Windows));

    [Theory]
    [InlineData("/home/test/Documents", new[] { "/home/test/Documents/Taxes" }, true)]
    [InlineData("/home/test/documents", new[] { "/home/test/Documents" }, false)]
    public void ExcludingAUnixPathIsRefusedOnlyWhenItCoversAChosenFolderWithTheSameCase(string path, string[] folders, bool expected) =>
        Assert.Equal(expected, Exclusions.WouldExcludeAnyFolder(path, folders, PathStyle.Unix));

    [Theory]
    [InlineData(@"**\node_modules", "node_modules")]
    [InlineData(@"C:\Users\test\Videos\[[]old]", @"~\Videos\[old]")]
    [InlineData(@"D:\Scratch", @"D:\Scratch")]
    [InlineData("*.iso", "*.iso")]
    public void AnExclusionIsLabelledTheWayTheUserWouldTypeIt(string pattern, string label) =>
        Assert.Equal(label, Exclusions.Label(pattern, Home, Windows));

    [Theory]
    [InlineData("**/node_modules", "node_modules")]
    [InlineData("/home/test/Videos/[[]old]", "~/Videos/[old]")]
    [InlineData(@"**\node_modules", @"**\node_modules")]
    public void AUnixExclusionIsLabelledTheWayTheUserWouldTypeIt(string pattern, string label) =>
        Assert.Equal(label, Exclusions.Label(pattern, UnixHome, PathStyle.Unix));

    [Fact]
    public void SearchingExclusionsMatchesThePatternOrItsLabelIgnoringCase()
    {
        string[] patterns = [@"C:\Users\test\Downloads\Old", @"**\node_modules", "*.iso"];

        Assert.Equal([@"C:\Users\test\Downloads\Old"], Exclusions.Matching(patterns, @"~\down", Home, Windows));
        Assert.Equal([@"**\node_modules"], Exclusions.Matching(patterns, " NODE ", Home, Windows));
        Assert.Equal(patterns, Exclusions.Matching(patterns, "  ", Home, Windows));
    }
}
