using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.ResticWrapper;

public class PathStyleTests
{
    private static PathStyle Style(string name) => name == "windows" ? PathStyle.Windows : PathStyle.Unix;

    [Theory]
    [InlineData(@"C:\Users\Sam\Documents", "/C/Users/Sam/Documents")]
    [InlineData(@"D:\", "/D")]
    [InlineData(@"C:\Users\Sam\[Draft] notes", "/C/Users/Sam/[Draft] notes")]
    [InlineData(@"\\nas\photos\2025", @"/\\nas\photos/2025")]
    [InlineData(@"\\nas\photos", @"/\\nas\photos")]
    [InlineData(@"\\?\C:\Users\Sam\Documents", @"/\\?\C:/Users/Sam/Documents")]
    public void WindowsTreePathsRoundTripToThePathTheyCameFrom(string local, string tree)
    {
        Assert.Equal(tree, PathStyle.Windows.ToTreePath(local));
        Assert.Equal(local.TrimEnd('\\'), PathStyle.Windows.FromTreePath(tree).TrimEnd('\\'));
    }

    [Theory]
    [InlineData("/home/sam/Documents", "/home/sam/Documents")]
    [InlineData("/home/sam/Documents/", "/home/sam/Documents")]
    [InlineData(@"/home/sam/back\slash", @"/home/sam/back\slash")]
    [InlineData("/", "/")]
    public void UnixTreePathsAreTheLocalPath(string local, string tree)
    {
        Assert.Equal(tree, PathStyle.Unix.ToTreePath(local));
        Assert.Equal(tree, PathStyle.Unix.FromTreePath(tree));
    }

    [Theory]
    [InlineData("/C/Users/Sam", "/C/Users")]
    [InlineData("/C", "/")]
    [InlineData("/", null)]
    [InlineData("relative", null)]
    public void TheParentOfATreePathIsTheFolderAboveIt(string path, string? parent) =>
        Assert.Equal(parent, ResticTreePath.Parent(path));

    [Theory]
    [InlineData("windows", @"C:\Users\test", @"C:\Users\test\Documents", true)]
    [InlineData("windows", @"C:\", @"C:\Users", true)]
    [InlineData("windows", @"C:\Users\test", @"c:\users\TEST\Documents", true)]
    [InlineData("windows", @"C:\Users\test", @"C:\Users\testing", false)]
    [InlineData("windows", @"C:\Users\test", @"C:\Users\test", false)]
    [InlineData("unix", "/home/test", "/home/test/Documents", true)]
    [InlineData("unix", "/", "/home", true)]
    [InlineData("unix", "/home/test", "/home/Test/Documents", false)]
    [InlineData("unix", "/home/test", "/home/testing", false)]
    [InlineData("unix", "/home/test", "/home/test", false)]
    public void AFolderIsStrictlyUnderAnotherOnlyInsideIt(string style, string ancestor, string path, bool expected) =>
        Assert.Equal(expected, Style(style).IsStrictlyUnder(ancestor, path));

    [Theory]
    [InlineData("windows", @"C:\Users\test", @"c:\users\TEST", true)]
    [InlineData("windows", @"C:\Users\test", @"C:\Users\test\Music", true)]
    [InlineData("windows", @"C:\Users\test", @"D:\Music", false)]
    [InlineData("unix", "/home/test", "/home/test", true)]
    [InlineData("unix", "/home/test", "/home/TEST", false)]
    public void AFolderIsSameOrUnderItselfAndWhatItContains(string style, string ancestor, string path, bool expected) =>
        Assert.Equal(expected, Style(style).IsSameOrUnder(ancestor, path));

    [Theory]
    [InlineData("windows", @"C:\Users\Sam\", "Sam")]
    [InlineData("windows", @"C:\", "C:")]
    [InlineData("windows", "/C/Users", "Users")]
    [InlineData("windows", @"/\\nas\photos", "photos")]
    [InlineData("unix", "/home/sam/", "sam")]
    [InlineData("unix", @"/home/back\slash", @"back\slash")]
    [InlineData("unix", "/", "/")]
    public void AFolderIsNamedByItsLastComponent(string style, string path, string name) =>
        Assert.Equal(name, Style(style).FolderName(path));

    [Theory]
    [InlineData("windows", @"C:\Restore", "Notes", @"C:\Restore\Notes")]
    [InlineData("windows", @"C:\", "Notes", @"C:\Notes")]
    [InlineData("unix", "/tmp/restore", "Notes", "/tmp/restore/Notes")]
    [InlineData("unix", "/", "Notes", "/Notes")]
    public void CombiningAddsOneSeparator(string style, string directory, string name, string expected) =>
        Assert.Equal(expected, Style(style).Combine(directory, name));

    [Theory]
    [InlineData("windows", @"C:\Restore\Notes", @"C:\Restore")]
    [InlineData("windows", @"C:\Notes", @"C:\")]
    [InlineData("windows", @"\\nas\photos\2025", @"\\nas\photos")]
    [InlineData("windows", @"C:\", null)]
    [InlineData("unix", "/tmp/restore/Notes/", "/tmp/restore")]
    [InlineData("unix", "/Notes", "/")]
    [InlineData("unix", "/", null)]
    [InlineData("unix", "Notes", null)]
    public void TheParentIsTheFolderAboveKeepingTheRoot(string style, string path, string? parent) =>
        Assert.Equal(parent, Style(style).Parent(path));

    [Theory]
    [InlineData("windows", @"C:\Users\test\\", @"C:\Users\test")]
    [InlineData("windows", @"C:\", @"C:\")]
    [InlineData("unix", "/home/test//", "/home/test")]
    [InlineData("unix", "/", "/")]
    public void TrimmingTrailingSeparatorsKeepsTheRoot(string style, string path, string expected) =>
        Assert.Equal(expected, Style(style).TrimTrailingSeparators(path));

    [Fact]
    public void OnlyWindowsPathsIgnoreCase()
    {
        Assert.True(PathStyle.Windows.PathEquals(@"C:\Users\Test", @"c:\users\test"));
        Assert.False(PathStyle.Unix.PathEquals("/home/Test", "/home/test"));
        Assert.Contains("/HOME", new HashSet<string>(["/home"], PathStyle.Windows.Comparer));
        Assert.DoesNotContain("/HOME", new HashSet<string>(["/home"], PathStyle.Unix.Comparer));
    }

    [Fact]
    public void TheCurrentStyleIsTheRunningSystems() =>
        Assert.Same(OperatingSystem.IsWindows() ? PathStyle.Windows : PathStyle.Unix, PathStyle.Current);
}
