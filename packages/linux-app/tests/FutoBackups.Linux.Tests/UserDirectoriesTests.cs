using FutoBackups.Core.Onboarding;
using FutoBackups.Linux.Platform;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

public sealed class UserDirectoriesTests
{
    private const string Home = "/home/ada";

    [Fact]
    public void ConfiguredDirectoriesExpandHome()
    {
        var directories = UserDirectories.Parse(Home, """
            # This file is written by xdg-user-dirs-update
            XDG_DESKTOP_DIR="$HOME/Schreibtisch"
            XDG_DOCUMENTS_DIR="$HOME/Dokumente"
            XDG_PICTURES_DIR="/data/photos"
            """);

        Assert.Equal("/home/ada/Schreibtisch", directories.PathOf(UserDirectory.Desktop));
        Assert.Equal("/home/ada/Dokumente", directories.PathOf(UserDirectory.Documents));
        Assert.Equal("/data/photos", directories.PathOf(UserDirectory.Pictures));
    }

    [Fact]
    public void AMissingFileFallsBackToTheEnglishNames()
    {
        var directories = UserDirectories.Parse(Home, string.Empty);

        Assert.Equal("/home/ada/Documents", directories.PathOf(UserDirectory.Documents));
        Assert.Equal("/home/ada/Downloads", directories.PathOf(UserDirectory.Download));
        Assert.Equal("/home/ada/Videos", directories.PathOf(UserDirectory.Videos));
    }

    [Fact]
    public void ADirectoryDisabledByPointingAtHomeIsNotTheWholeHomeFolder()
    {
        var directories = UserDirectories.Parse(Home, "XDG_MUSIC_DIR=\"$HOME/\"\nXDG_VIDEOS_DIR=\"$HOME\"");

        Assert.Equal("/home/ada/Music", directories.PathOf(UserDirectory.Music));
        Assert.Equal("/home/ada/Videos", directories.PathOf(UserDirectory.Videos));
    }

    [Fact]
    public void MusicAndVideosInOneFolderAreBackedUpOnceByAPreset()
    {
        var known = new LinuxKnownFolders(Home, UserDirectories.Parse(Home, "XDG_MUSIC_DIR=\"$HOME/Media\"\nXDG_VIDEOS_DIR=\"$HOME/Media\""));

        var selection = new FolderSelection(known, PathStyle.Unix, FolderBundle.EssentialsAndMedia, _ => true, path => path);

        Assert.Equal(["/home/ada/Documents", "/home/ada/Desktop", "/home/ada/Pictures", "/home/ada/Media"], selection.Paths);
    }

    [Theory]
    [InlineData(Home, @"XDG_DOCUMENTS_DIR=""$HOME//Projects""", "/home/ada/Projects")]
    [InlineData(Home, @"XDG_DOCUMENTS_DIR=""$HOME/Projects//""", "/home/ada/Projects")]
    [InlineData(Home, @"XDG_DOCUMENTS_DIR=""/""", "/")]
    [InlineData(Home, @"XDG_DOCUMENTS_DIR=""$HOME//""", "/home/ada/Documents")]
    [InlineData("/home/ada/", @"XDG_DOCUMENTS_DIR=""$HOME""", "/home/ada/Documents")]
    [InlineData("/home/ada/", @"XDG_DOCUMENTS_DIR=""$HOME/Projects""", "/home/ada/Projects")]
    public void ExtraSlashesKeepTheHomePrefixAndTheRoot(string home, string line, string expected)
    {
        var directories = UserDirectories.Parse(home, line);

        Assert.Equal(expected, directories.PathOf(UserDirectory.Documents));
    }

    [Theory]
    [InlineData(@"XDG_DOCUMENTS_DIR=""$HOME/back\\slash""", @"/home/ada/back\slash")]
    [InlineData(@"XDG_DOCUMENTS_DIR=""$HOME/trailing\\""", @"/home/ada/trailing\")]
    [InlineData(@"XDG_DOCUMENTS_DIR=""$HOME/a\\\""b""", @"/home/ada/a\""b")]
    [InlineData(@"XDG_DOCUMENTS_DIR=""/data/\$HOME/\`x\`""", "/data/$HOME/`x`")]
    [InlineData(@"XDG_DOCUMENTS_DIR=""\$HOME/Docs""", "/home/ada/Documents")]
    public void EscapedCharactersInADirectoryAreDecodedOnce(string line, string expected)
    {
        var directories = UserDirectories.Parse(Home, line);

        Assert.Equal(expected, directories.PathOf(UserDirectory.Documents));
    }

    [Theory]
    [InlineData("XDG_DOCUMENTS_DIR=$HOME/Docs")]
    [InlineData("XDG_DOCUMENTS_DIR=\"relative/Docs\"")]
    [InlineData("XDG_TEMPLATES_DIR=\"$HOME/Templates\"")]
    public void UnquotedRelativeAndUnknownEntriesAreIgnored(string line)
    {
        var directories = UserDirectories.Parse(Home, line);

        Assert.Equal("/home/ada/Documents", directories.PathOf(UserDirectory.Documents));
    }
}
