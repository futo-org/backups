using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Engine;

public class RestorePlanTests
{
    [Fact]
    public void ARenamedCollisionDropsAWholeCharacterWhenShorteningTheName()
    {
        var name = new string('a', 253) + "\U0001F600";
        var target = @"C:\Users\test\Restored";
        var entry = new SnapshotEntry(name, $"/C/Users/test/{name}", ResticNodeKind.Directory);

        var claimed = RestorePlan.ClaimName(entry, target, new HashSet<string>(), PathStyle.Windows, path => path != $@"{target}\{name}");

        Assert.Equal($@"{target}\{new string('a', 253)} 2", claimed);
    }

    [Fact]
    public void ARenamedCollisionWithAnExtensionTooLongToKeepNumbersTheShortenedWholeName()
    {
        var name = "a." + new string('b', 253);
        var target = @"C:\Users\test\Restored";
        var entry = new SnapshotEntry(name, $"/C/Users/test/{name}", ResticNodeKind.File);

        var claimed = RestorePlan.ClaimName(entry, target, new HashSet<string>(), PathStyle.Windows, path => path != $@"{target}\{name}");

        Assert.Equal($@"{target}\a.{new string('b', 251)} 2", claimed);
    }

    [Fact]
    public void ARenamedUnixCollisionFitsTheNameIntoTwoHundredAndFiftyFiveBytes()
    {
        var name = new string('\u732B', 85);
        var entry = new SnapshotEntry(name, $"/home/sam/{name}", ResticNodeKind.File);

        var claimed = RestorePlan.ClaimName(entry, "/home/sam/Restored", new HashSet<string>(), PathStyle.Unix, path => path != $"/home/sam/Restored/{name}");

        Assert.Equal($"/home/sam/Restored/{new string('\u732B', 84)} 2", claimed);
    }

    [Fact]
    public void WindowsRootsRestoreIntoNumberedFoldersNamedWithoutTheirDriveColon()
    {
        var items = RestorePlan.Items([@"C:\", @"D:\Photos", @"E:\photos"], @"C:\Restore", PathStyle.Windows, _ => false);

        Assert.Equal([new RestoreItem("/C", @"C:\Restore\C"), new RestoreItem("/D/Photos", @"C:\Restore\Photos"), new RestoreItem("/E/photos", @"C:\Restore\photos 2")], items);
    }

    [Fact]
    public void UnixFoldersKeepTheirColonsAndOnlyAnExactNameCollides()
    {
        var items = RestorePlan.Items(["/home/sam/notes:", "/home/sam/Photos", "/media/photos", "/media/Photos"], "/home/sam/Restore", PathStyle.Unix, _ => false);

        Assert.Equal(
            [
                new RestoreItem("/home/sam/notes:", "/home/sam/Restore/notes:"),
                new RestoreItem("/home/sam/Photos", "/home/sam/Restore/Photos"),
                new RestoreItem("/media/photos", "/home/sam/Restore/photos"),
                new RestoreItem("/media/Photos", "/home/sam/Restore/Photos 2"),
            ],
            items);
    }

    [Fact]
    public void TheUnixRootRestoresIntoANamedFolderAndRetriesStayInsideTheTarget()
    {
        var item = Assert.Single(RestorePlan.Items(["/"], "/tmp/Restore", PathStyle.Unix, _ => false));

        var claimed = RestorePlan.ClaimTarget(item, new HashSet<string>(), PathStyle.Unix, path => path != "/tmp/Restore/Root");

        Assert.Equal(new RestoreItem("/", "/tmp/Restore/Root"), item);
        Assert.Equal("/tmp/Restore/Root 2", claimed);
    }

    [Fact]
    public void FilesAtTheUnixRootRestoreFromTheRootWhileFoldersThereRestoreWhole()
    {
        SnapshotEntry[] entries = [new("home", "/home", ResticNodeKind.Directory), new("swapfile", "/swapfile", ResticNodeKind.File), new("bin", "/bin", ResticNodeKind.Symlink), new("/", "/", ResticNodeKind.Directory)];

        var batches = RestorePlan.Batches(entries, "/tmp/Restore", PathStyle.Unix);

        Assert.Equal(
            [
                new RestoreBatch.Folder(new RestoreItem("/home", "/tmp/Restore/home")),
                new RestoreBatch.Folder(new RestoreItem("/", "/tmp/Restore/Root")),
            ],
            batches.OfType<RestoreBatch.Folder>());
        var children = Assert.Single(batches.OfType<RestoreBatch.Children>());
        Assert.Equal("/", children.Parent);
        Assert.Equal(["swapfile", "bin"], children.Entries.Select(entry => entry.Name));
    }

    [Fact]
    public void ClaimingATargetTakesTheNextFreeNumberInTheSameFolder()
    {
        var item = new RestoreItem("/home/sam/Photos", "/home/sam/Restore/Photos");

        var claimed = RestorePlan.ClaimTarget(item, new HashSet<string>(), PathStyle.Unix, path => path != "/home/sam/Restore/Photos");

        Assert.Equal("/home/sam/Restore/Photos 2", claimed);
    }

    [Fact]
    public void AStagingFolderIsClaimedBesideTheRestoredItemsWithoutTakingTheirNames()
    {
        var target = Directory.CreateTempSubdirectory("futo-staging-").FullName;

        var staging = RestorePlan.ClaimStaging(target, new HashSet<string> { RestorePlan.NameKey(RestorePlan.StagingName, PathStyle.Current) }, PathStyle.Current, RestorePlan.CreateDirectoryExclusively);

        Assert.Equal(Path.Combine(target, RestorePlan.StagingName + " 2"), staging);
        Assert.True(Directory.Exists(staging));
        Directory.Delete(target, true);
    }

    [Theory]
    [InlineData("unix", "/restore")]
    [InlineData("windows", @"C:\restore")]
    public void ChildrenWhoseNamesDifferOnlyInCaseNeverShareAStagingFolder(string style, string target)
    {
        SnapshotEntry[] entries = [new("a.txt", "/data/a.txt", ResticNodeKind.File), new("A.TXT", "/data/A.TXT", ResticNodeKind.File), new("b.txt", "/data/b.txt", ResticNodeKind.File)];

        var batches = RestorePlan.Batches(entries, target, style == "windows" ? PathStyle.Windows : PathStyle.Unix);

        Assert.Equal([["a.txt"], ["A.TXT", "b.txt"]], batches.Cast<RestoreBatch.Children>().Select(batch => batch.Entries.Select(entry => entry.Name).ToArray()));
    }
}
