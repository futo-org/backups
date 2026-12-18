using System.Globalization;
using System.Text.Json;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Restic;

public class BackupWarningsTests
{
    [Fact]
    public void TheCopiedListKeepsWindowsPathsAsTheyAreAndOneWarningPerLine()
    {
        var warnings = new BackupWarnings(
            [
                new BackupWarning(@"C:\Users\Sam\Documents\Mail.pst", "The process cannot access the file because it is being used by another process."),
                new BackupWarning(@"C:\Users\Sam\notes.txt", "Access is denied.\nTry again."),
            ],
            2);

        Assert.Equal(
            @"C:\Users\Sam\Documents\Mail.pst: The process cannot access the file because it is being used by another process." + "\n" +
            @"C:\Users\Sam\notes.txt: Access is denied.\nTry again.",
            warnings.ListText());
    }

    [Fact]
    public void WarningsFromBothDestinationsAreListedTogetherAndAFileMissedByBothCountsOnce()
    {
        var futo = new BackupWarnings([new BackupWarning(@"C:\Data\locked.db", "Locked"), new BackupWarning(@"C:\Data\a.txt", "Access is denied.")], 2);
        var s3 = new BackupWarnings([new BackupWarning(@"c:\data\LOCKED.db", "Locked"), new BackupWarning(@"C:\Data\b.txt", "Access is denied.")], 3);

        var merged = BackupWarnings.Merging([futo, s3], PathStyle.Windows);

        Assert.Equal([@"C:\Data\locked.db", @"C:\Data\a.txt", @"C:\Data\b.txt"], merged.Items.Select(item => item.Path));
        Assert.Equal(4, merged.Total);
        Assert.Same(futo, BackupWarnings.Merging([futo], PathStyle.Windows));
    }

    [Fact]
    public void TheHeadlineAndListTitleCountEveryWarning()
    {
        var warnings = new BackupWarnings([new BackupWarning(@"C:\a", "x")], 3);
        Assert.Equal("Could not back up 3 files", warnings.Headline);
        Assert.Equal("Showing the first 1 of 3", warnings.ListTitle);
    }

    [Fact]
    public void SkippedFoldersAreCalledFoldersAndNotPromisedARetry()
    {
        var nas = new BackupWarning("/home/sam/nas", Text.WarningSkippedNetwork);
        var drive = new BackupWarning("/home/sam/drive", Text.WarningSkippedFuse);

        var one = new BackupWarnings([nas], 1, 1);
        var two = new BackupWarnings([nas, drive], 2, 2);

        Assert.Equal(Text.StatusHeadlineOneFolderNotBackedUp, one.Headline);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineFoldersNotBackedUp, 2), two.Headline);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusFoldersNotBackedUp, 2), two.Summary);
        Assert.Equal(Text.OverviewWarningsIntroSkipped, two.Intro);
    }

    [Fact]
    public void SkippedFoldersBesideUnreadableFilesAreCountedTogether()
    {
        var warnings = new BackupWarnings([new BackupWarning("/home/sam/nas", Text.WarningSkippedNetwork), new BackupWarning("/home/sam/a.txt", "Permission denied")], 4, 1);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineItemsNotBackedUp, 4), warnings.Headline);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusItemsNotBackedUp, 4), warnings.Summary);
        Assert.Equal(Text.OverviewWarningsIntroMixed, warnings.Intro);
    }

    [Fact]
    public void UnreadableFilesKeepTheirWording()
    {
        var warnings = new BackupWarnings([new BackupWarning("/home/sam/a.txt", "Permission denied"), new BackupWarning("/home/sam/b.txt", "Permission denied")], 2);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineFiles, 2), warnings.Headline);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusCouldNotBackUpFiles, 2), warnings.Summary);
        Assert.Equal(Text.OverviewWarningsIntro, warnings.Intro);
    }

    [Fact]
    public void AListCutShortOfSkippedFoldersStillCallsThemFolders()
    {
        var warnings = new BackupWarnings([new BackupWarning("/home/sam/nas", Text.WarningSkippedNetwork)], 501, 501);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineFoldersNotBackedUp, 501), warnings.Headline);
        Assert.Equal(Text.OverviewWarningsIntroSkipped, warnings.Intro);
    }

    [Fact]
    public void ASavedRunRemembersHowManyFoldersWereSkippedAndWritesNothingWithoutThem()
    {
        var skipped = new BackupWarnings([new BackupWarning("/home/sam/nas", Text.WarningSkippedNetwork), new BackupWarning("/home/sam/a.txt", "Permission denied")], 2, 1);
        var files = new BackupWarnings([new BackupWarning("/home/sam/a.txt", "Permission denied")], 1);

        var json = JsonSerializer.Serialize(skipped, ConfigStore.JsonOptions);

        Assert.Equal(skipped.Items, JsonSerializer.Deserialize<BackupWarnings>(json, ConfigStore.JsonOptions)!.Items);
        Assert.Equal(1, JsonSerializer.Deserialize<BackupWarnings>(json, ConfigStore.JsonOptions)!.SkippedFolders);
        Assert.DoesNotContain("skippedFolders", JsonSerializer.Serialize(files, ConfigStore.JsonOptions), StringComparison.Ordinal);
    }

    [Fact]
    public void ItemErrorsBecomeWarningsWithoutTheRepeatedPath()
    {
        var stderr = """
            {"message_type":"error","error":{"message":"open C:\\Data\\locked.db: the process cannot access the file"},"during":"archival","item":"C:\\Data\\locked.db"}
            {"message_type":"status","percent_done":0.5}
            not json at all
            """;

        var warnings = BackupWarnings.Collect(stderr, PathStyle.Windows);

        Assert.Equal([new BackupWarning(@"C:\Data\locked.db", "The process cannot access the file")], warnings.Items);
        Assert.Equal("FUTO Backups could not back up 1 file.", warnings.Summary);
    }

    [Fact]
    public void ChosenFoldersThatAreMissingOrUnreadableAreReportedToo()
    {
        var warnings = BackupWarnings.Collect("D:\\Gone does not exist, skipping\r\nE:\\Locked cannot be accessed, skipping\r\n", PathStyle.Windows);

        Assert.Equal([new BackupWarning(@"D:\Gone", "Does not exist"), new BackupWarning(@"E:\Locked", "Cannot be accessed")], warnings.Items);
    }

    [Fact]
    public void AFileSeenWhileScanningKeepsTheReasonFromSavingIt()
    {
        var stderr = """
            {"message_type":"error","error":{"message":"lstat failed"},"during":"scan","item":"C:\\a.txt"}
            {"message_type":"error","error":{"message":"read failed"},"during":"archival","item":"c:\\A.TXT"}
            """;

        var warnings = BackupWarnings.Collect(stderr, PathStyle.Windows);

        Assert.Equal(1, warnings.Total);
        Assert.Equal("Read failed", Assert.Single(warnings.Items).Reason);
    }

    [Fact]
    public void OnUnixFilesDifferingOnlyInCaseAreSeparateWarnings()
    {
        var stderr = """
            {"message_type":"error","error":{"message":"lstat failed"},"during":"scan","item":"/home/sam/a.txt"}
            {"message_type":"error","error":{"message":"read failed"},"during":"archival","item":"/home/sam/A.TXT"}
            """;

        var warnings = BackupWarnings.Collect(stderr, PathStyle.Unix);

        Assert.Equal(2, warnings.Total);
        Assert.Equal(["Lstat failed", "Read failed"], warnings.Items.Select(item => item.Reason));
    }

    [Fact]
    public void BeyondTheLimitWarningsAreCountedButNotListed()
    {
        var stderr = string.Join('\n', Enumerable.Range(1, 5).Select(index => $$"""{"message_type":"error","error":{"message":"denied"},"item":"C:\\f{{index}}"}"""));

        var warnings = BackupWarnings.Collect(stderr, PathStyle.Windows, limit: 2);

        Assert.Equal(5, warnings.Total);
        Assert.Equal(2, warnings.Items.Count);
        Assert.True(warnings.IsTruncated);
        Assert.Equal("FUTO Backups could not back up 5 files.", warnings.Summary);
    }

    [Fact]
    public void NoWarningsHaveNoSummary() => Assert.Null(BackupWarnings.Collect(string.Empty, PathStyle.Windows).Summary);
}
