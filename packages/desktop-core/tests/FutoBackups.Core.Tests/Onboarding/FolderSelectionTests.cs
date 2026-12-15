using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Onboarding;

public class FolderSelectionTests
{
    private const string Home = @"C:\Users\test";

    private sealed class KnownFolders(string? downloads = null) : IKnownFolders
    {
        public string Home => FolderSelectionTests.Home;

        public string PathOf(StandardFolder folder) => folder == StandardFolder.Downloads && downloads is not null ? downloads : $@"{Home}\{folder}";
    }

    private sealed class UnixKnownFolders : IKnownFolders
    {
        public string Home => "/home/test";

        public string PathOf(StandardFolder folder) => $"{Home}/{folder}";
    }

    private sealed class SharedMediaFolders : IKnownFolders
    {
        public string Home => "/home/test";

        public string PathOf(StandardFolder folder) => folder is StandardFolder.Music or StandardFolder.Videos ? $"{Home}/Media" : $"{Home}/{folder}";
    }

    private static FolderSelection Selection(FolderBundle bundle = FolderBundle.EssentialsAndMedia, params string[] missing) =>
        new(new KnownFolders(), PathStyle.Windows, bundle, path => !missing.Contains(path), path => path);

    [Fact]
    public void EssentialsAndMediaSelectsTheMediaFoldersButNotDownloads() =>
        Assert.Equal([$@"{Home}\Documents", $@"{Home}\Desktop", $@"{Home}\Pictures", $@"{Home}\Videos", $@"{Home}\Music"], Selection().Paths);

    [Fact]
    public void FoldersThatDoNotExistAreNotOffered()
    {
        var selection = Selection(FolderBundle.Essentials, $@"{Home}\Desktop");

        Assert.DoesNotContain(new FolderChoice.Standard(StandardFolder.Desktop), selection.Choices);
        Assert.Equal([$@"{Home}\Documents"], selection.Paths);
    }

    [Fact]
    public void EverythingBacksUpTheUserFolderAloneAndCoversTheRest()
    {
        var selection = Selection(FolderBundle.Everything);
        var documents = new FolderChoice.Standard(StandardFolder.Documents);

        selection.Set(documents, true);

        Assert.Equal([Home], selection.Paths);
        Assert.Equal(new FolderChoice.Home(), selection.CoveringChoice(documents));
        Assert.True(selection.IsIncluded(new FolderChoice.Standard(StandardFolder.Downloads)));
    }

    [Fact]
    public void AnAddedKnownFolderSelectsItInsteadOfAddingItTwice()
    {
        var selection = Selection(FolderBundle.Essentials);
        var count = selection.Choices.Count;

        selection.AddOthers([$@"{Home}\downloads", @"D:\Projects"]);

        Assert.Equal(count + 1, selection.Choices.Count);
        Assert.True(selection.IsSelected(new FolderChoice.Standard(StandardFolder.Downloads)));
        Assert.Contains(@"D:\Projects", selection.Paths);
    }

    [Fact]
    public void AnAddedUnixFolderDifferingOnlyInCaseIsAddedAsItsOwnFolder()
    {
        var selection = new FolderSelection(new UnixKnownFolders(), PathStyle.Unix, FolderBundle.Essentials, _ => true, path => path);
        var count = selection.Choices.Count;

        selection.AddOthers(["/home/test/downloads", "/home/test/Downloads"]);

        Assert.Equal(count + 1, selection.Choices.Count);
        Assert.True(selection.IsSelected(new FolderChoice.Standard(StandardFolder.Downloads)));
        Assert.Contains("/home/test/downloads", selection.Paths);
    }

    [Fact]
    public void AddedFoldersAreMadeFullPathsFirst()
    {
        var selection = new FolderSelection(new UnixKnownFolders(), PathStyle.Unix, FolderBundle.Essentials, _ => true, path => "/home/test/" + path);

        selection.AddOthers(["Downloads"]);

        Assert.True(selection.IsSelected(new FolderChoice.Standard(StandardFolder.Downloads)));
    }

    [Fact]
    public void AUnixFolderIsCoveredOnlyByAFolderAboveItWithTheSameCase()
    {
        var selection = new FolderSelection(new UnixKnownFolders(), PathStyle.Unix, FolderBundle.Everything, _ => true, path => path);

        selection.AddOthers(["/home/Test/Projects"]);

        Assert.Equal(["/home/test", "/home/Test/Projects"], selection.Paths);
        Assert.Equal("Projects", selection.NameOf(new FolderChoice.Other("/home/Test/Projects")));
    }

    [Fact]
    public void ADownloadsFolderMovedOutsideTheUserFolderIsOfferedAndSelectedWhereItIs()
    {
        var downloads = new FolderChoice.Standard(StandardFolder.Downloads);
        var selection = new FolderSelection(new KnownFolders(@"D:\Downloads"), PathStyle.Windows, FolderBundle.Everything, path => path != $@"{Home}\Downloads", path => path);
        var count = selection.Choices.Count;

        selection.AddOthers([@"D:\downloads"]);

        Assert.Equal(count, selection.Choices.Count);
        Assert.True(selection.IsSelected(downloads));
        Assert.Null(selection.CoveringChoice(downloads));
        Assert.Equal([@"D:\Downloads", Home], selection.Paths);
    }

    [Fact]
    public void ChangingTheBundleKeepsAddedFolders()
    {
        var selection = Selection();
        selection.AddOthers([@"D:\Projects"]);

        selection.Apply(FolderBundle.Essentials);

        Assert.Equal([$@"{Home}\Documents", $@"{Home}\Desktop", @"D:\Projects"], selection.Paths);
    }

    [Fact]
    public void NothingSelectedCannotContinue()
    {
        var selection = Selection(FolderBundle.Essentials);

        selection.Set(new FolderChoice.Standard(StandardFolder.Documents), false);
        selection.Set(new FolderChoice.Standard(StandardFolder.Desktop), false);

        Assert.False(selection.CanContinue);
    }

    [Fact]
    public void ATotalWithAnUnreadableFolderIsAtLeastTheSum()
    {
        Assert.Equal(new FolderSize.AtLeast(30).Text, FolderSizer.TotalText([new FolderSize.Bytes(10), new FolderSize.AtLeast(20)]));
        Assert.Equal(new FolderSize.Calculating().Text, FolderSizer.TotalText([new FolderSize.Bytes(10), new FolderSize.Calculating()]));
    }

    [Fact]
    public void CompletingOnboardingAddsTheChosenFoldersOnce()
    {
        var date = new DateTimeOffset(2026, 11, 27, 12, 0, 0, TimeSpan.Zero);
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { Folders = [$@"{Home}\Documents"] };

        var completed = config.CompletingOnboarding([$@"{Home}\documents", @"D:\Projects"], date, PathStyle.Windows);

        Assert.Equal([$@"{Home}\Documents", @"D:\Projects"], completed.Folders);
        Assert.Equal(date, completed.OnboardingCompletedAt);
        Assert.Equal(date, completed.ScheduleAnchor);
        Assert.False(completed.NeedsOnboarding());
    }

    [Fact]
    public void TwoStandardFoldersAtOnePathAreChosenOnce()
    {
        var selection = new FolderSelection(new SharedMediaFolders(), PathStyle.Unix, FolderBundle.EssentialsAndMedia, _ => true, path => path);

        Assert.Equal(["/home/test/Documents", "/home/test/Desktop", "/home/test/Pictures", "/home/test/Media"], selection.Paths);
    }

    [Fact]
    public void CompletingOnboardingWithAFolderChosenTwiceAddsItOnce()
    {
        var date = new DateTimeOffset(2026, 11, 27, 12, 0, 0, TimeSpan.Zero);
        var config = AppConfig.Defaults("pc", "/home/test", DesktopPlatform.Linux);

        var completed = config.CompletingOnboarding(["/a", "/a"], date, PathStyle.Unix);

        Assert.Equal(["/a"], completed.Folders);
    }

    [Fact]
    public void CompletingOnboardingOnUnixKeepsFoldersThatDifferOnlyInCase()
    {
        var date = new DateTimeOffset(2026, 11, 27, 12, 0, 0, TimeSpan.Zero);
        var config = AppConfig.Defaults("pc", "/home/test", DesktopPlatform.Linux) with { Folders = ["/home/test/Documents"] };

        var completed = config.CompletingOnboarding(["/home/test/documents", "/home/test/Documents"], date, PathStyle.Unix);

        Assert.Equal(["/home/test/Documents", "/home/test/documents"], completed.Folders);
    }
}
