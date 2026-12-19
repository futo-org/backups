using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Util;

public class ExcludePatternTests
{
    [Theory]
    [InlineData("*.go", @"C:\foo\bar\test.go", true)]
    [InlineData("*.go", @"C:\foo\bar\test.go.bak", false)]
    [InlineData("bar", @"C:\foo\bar\test.go", true)]
    [InlineData(@"C:\foo", @"C:\foo\bar\test.go", true)]
    [InlineData(@"C:\foo\bar", @"C:\foo", false)]
    [InlineData(@"D:\foo", @"C:\foo\bar", false)]
    [InlineData(@"foo\bar", @"C:\x\foo\bar\y", true)]
    [InlineData("foo/bar", @"C:\x\foo\bar\y", true)]
    [InlineData(@"**\node_modules", @"C:\a\b\node_modules", true)]
    [InlineData(@"**\node_modules", @"C:\a\node_modules_old", false)]
    [InlineData(@"foo\**\bar", @"C:\x\foo\a\b\bar", true)]
    [InlineData(@"foo\**\bar", @"C:\x\foo\a\b\baz", false)]
    [InlineData(@"C:\Users\x\AppData\Local\Packages\*\LocalCache", @"C:\Users\x\AppData\Local\Packages\App.1\LocalCache", true)]
    [InlineData(@"C:\Users\x\AppData\Local\Packages\*\LocalCache", @"C:\Users\x\AppData\Local\Packages\App.1", false)]
    [InlineData(@"C:\Users\x\AppData\Local\Temp", @"C:\Users\x\AppData\Local\TempOld", false)]
    [InlineData("[a-c]at", @"C:\x\bat", true)]
    [InlineData("[^a-c]at", @"C:\x\bat", false)]
    [InlineData("ca?", @"C:\x\cat", true)]
    [InlineData("photo?.jpg", "C:\\x\\photo\U0001F600.jpg", true)]
    [InlineData("photo??.jpg", "C:\\x\\photo\U0001F600.jpg", false)]
    [InlineData("[\U0001F600-\U0001F602]", "C:\\x\\\U0001F601", true)]
    [InlineData(@"**\$Recycle.Bin", @"C:\$RECYCLE.BIN", true)]
    [InlineData(@"C:\Users\X\DOCUMENTS", @"c:\users\x\Documents\a.txt", true)]
    [InlineData(@"C:\foo\..\bar\", @"C:\bar\x", true)]
    public void MatchesLikeResticsCaseInsensitiveWindowsExcludeFilter(string pattern, string path, bool expected) =>
        Assert.Equal(expected, ExcludePattern.Parse(pattern, PathStyle.Windows)!.Matches(path));

    [Theory]
    [InlineData("*.go", "/foo/bar/test.go", true)]
    [InlineData("/foo", "/foo/bar/test.go", true)]
    [InlineData("/Foo", "/foo/bar", false)]
    [InlineData("**/node_modules", "/a/b/node_modules", true)]
    [InlineData("**/node_modules", "/a/b/Node_Modules", false)]
    [InlineData("foo/**/bar", "/x/foo/a/b/bar", true)]
    [InlineData("/home/x/.var/app/*/cache", "/home/x/.var/app/org.gnome.Maps/cache", true)]
    [InlineData("/home/x/.var/app/*/cache", "/home/x/.var/app/org.gnome.Maps", false)]
    [InlineData(@"a\b", "/x/a/b", false)]
    [InlineData(@"a\b", "/x/ab", true)]
    [InlineData(@"report\?.txt", "/x/report?.txt", true)]
    [InlineData(@"report\?.txt", "/x/reportA.txt", false)]
    [InlineData(@"report\?.txt", @"/x/report\a.txt", false)]
    [InlineData(@"[\]x]", "/y/]", true)]
    [InlineData(@"[\\]", @"/y/\", true)]
    [InlineData("/foo/../bar/", "/bar/x", true)]
    public void MatchesLikeResticsCaseSensitiveUnixExcludeFilter(string pattern, string path, bool expected) =>
        Assert.Equal(expected, ExcludePattern.Parse(pattern, PathStyle.Unix)!.Matches(path));

    [Theory]
    [InlineData("")]
    [InlineData("!keep")]
    [InlineData("[")]
    [InlineData("[]a]")]
    [InlineData("[z-a]")]
    public void RejectsPatternsResticWouldNotExclude(string pattern) => Assert.Null(ExcludePattern.Parse(pattern, PathStyle.Windows));

    [Theory]
    [InlineData(@"foo\")]
    [InlineData(@"[a\]")]
    public void RejectsUnixPatternsEndingInAnEscape(string pattern) => Assert.Null(ExcludePattern.Parse(pattern, PathStyle.Unix));
}
