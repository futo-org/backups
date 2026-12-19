using FutoBackups.Core.Engine;
using FutoBackups.Linux.Platform.Mounts;

namespace FutoBackups.Linux.Tests;

public sealed class SkippedMountFinderTests
{
    private const string Table = """
        22 1 0:21 / / rw,relatime shared:1 - btrfs /dev/nvme0n1p2 rw,subvol=/@
        23 22 0:22 / /var/home rw,relatime shared:2 - btrfs /dev/nvme0n1p2 rw,subvol=/@home
        24 23 0:45 / /var/home/alice/nas rw,relatime shared:3 - nfs4 nas:/export rw,vers=4.2
        25 23 0:46 / /var/home/alice/drive rw,nosuid,nodev shared:4 - fuse.rclone gdrive: rw,user_id=1000
        26 24 0:47 / /var/home/alice/nas/inner rw - nfs4 nas:/inner rw
        27 23 0:48 / /var/home/alice/.cache rw - tmpfs tmpfs rw
        28 23 0:49 / /var/home/alice/My\040Share rw - cifs //server/share rw
        29 23 0:50 / /var/home/alice/old rw - sshfs host: rw
        30 23 0:51 / /var/home/alice/photos rw - fuse.sshfs host:/photos rw
        31 23 0:52 / /var/home/alice/backup rw - ext4 /dev/sdb1 rw
        32 1 0:53 / /mnt/elsewhere rw - nfs4 nas:/other rw
        """;

    [Theory]
    [InlineData("nfs4", MountKind.Network)]
    [InlineData("cifs", MountKind.Network)]
    [InlineData("smb3", MountKind.Network)]
    [InlineData("ceph", MountKind.Network)]
    [InlineData("9p", MountKind.Network)]
    [InlineData("virtiofs", MountKind.Network)]
    [InlineData("fuse.rclone", MountKind.Fuse)]
    [InlineData("fuse.onedriver", MountKind.Fuse)]
    [InlineData("fuse", MountKind.Fuse)]
    [InlineData("fuseblk", MountKind.Fuse)]
    [InlineData("fusectl", MountKind.Local)]
    [InlineData("tmpfs", MountKind.Local)]
    [InlineData("ext4", MountKind.Local)]
    [InlineData("btrfs", MountKind.Local)]
    [InlineData("sshfs", MountKind.Local)]
    public void TheFilesystemTableMatchesTheHelpersPlan(string filesystem, MountKind kind) => Assert.Equal(kind, MountTable.KindOf(filesystem));

    [Fact]
    public void OctalEscapesInAMountPointAreDecoded()
    {
        var entries = MountTable.Parse("40 23 0:60 / /home/alice/My\\040Files\\011and\\134more rw - nfs4 nas:/ rw\n41 23 0:61 / /home/\\303\\251mile rw - fuse.rclone r: rw\n");

        Assert.Equal(["/home/alice/My Files\tand\\more", "/home/émile"], entries.Select(entry => entry.MountPoint));
        Assert.Equal([MountKind.Network, MountKind.Fuse], entries.Select(entry => entry.Kind));
    }

    [Fact]
    public void LinesWithoutTheSeparatorAreSkipped()
    {
        var entries = MountTable.Parse("garbage\n\n40 23 0:60 / /mnt rw shared:1 master:2 - nfs4 nas:/ rw\n");

        Assert.Equal(("/mnt", "nfs4"), (Assert.Single(entries).MountPoint, entries[0].Filesystem));
    }

    [Fact]
    public void AMountCoveredByALaterOneAtOrAboveItIsHidden()
    {
        var entries = MountTable.Parse("""
            22 1 0:21 / / rw - ext4 /dev/sda1 rw
            23 22 0:22 / /home/alice/nas rw - nfs4 nas:/ rw
            24 22 0:23 / /home/alice rw - ext4 /dev/sdb1 rw
            25 24 0:24 / /home/alice/drive rw - fuse.rclone r: rw
            26 25 0:25 / /home/alice/drive rw - tmpfs tmpfs rw
            """);

        Assert.Equal(["/", "/home/alice", "/home/alice/drive"], MountTable.Visible(entries).Select(entry => entry.MountPoint));
        Assert.Equal("tmpfs", MountTable.Visible(entries)[^1].Filesystem);
    }

    [Fact]
    public void AnOlderMountMovedOverANewerSubmountHidesItWhateverTheOrder()
    {
        var entries = MountTable.Parse("""
            22 1 0:21 / / rw - ext4 /dev/sda1 rw
            25 22 0:23 / /home/alice rw - ext4 /dev/sdb1 rw
            30 22 0:24 / /home/alice/nas rw - nfs4 nas:/ rw
            """);

        Assert.Equal(["/", "/home/alice"], MountTable.Visible(entries).Select(entry => entry.MountPoint));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void AMountInsideAChosenRemoteFolderIsSkippedWhicheverFolderComesFirst(bool reversed)
    {
        var finder = new SkippedMountFinder(Table, _ => null);
        string[] folders = reversed ? ["/var/home/alice/nas", "/var/home/alice"] : ["/var/home/alice", "/var/home/alice/nas"];

        var paths = finder.Find(folders, TestContext.Current.CancellationToken).Select(unit => unit.Path).ToList();

        Assert.Contains("/var/home/alice/nas", paths);
        Assert.Contains("/var/home/alice/nas/inner", paths);
    }

    [Fact]
    public void AFolderOnARemoteMountIsNotResolvedOnDisk()
    {
        var asked = new List<string>();
        var finder = new SkippedMountFinder(Table, path =>
        {
            asked.Add(path);
            return null;
        });

        finder.Find(["/var/home/alice/nas/photos", "/var/home/alice"], TestContext.Current.CancellationToken);

        Assert.DoesNotContain(asked, path => path.StartsWith("/var/home/alice/nas", StringComparison.Ordinal));
        Assert.Contains("/var/home/alice", asked);
    }

    [Fact]
    public void NetworkAndFuseMountsUnderAChosenFolderAreSpelledFromThatFolder()
    {
        var asked = new List<string>();
        var finder = new SkippedMountFinder(Table, path =>
        {
            asked.Add(path);
            return Linked(path);
        });

        var units = finder.Find(["/home/alice"], TestContext.Current.CancellationToken);

        Assert.Equal(
        [
            new DiskSnapshotUnit("/home/alice/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network),
            new DiskSnapshotUnit("/home/alice/drive", "fuse.rclone", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse),
            new DiskSnapshotUnit("/home/alice/photos", "fuse.sshfs", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse),
            new DiskSnapshotUnit("/home/alice/My Share", "cifs", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network),
        ],
        units);
        Assert.Equal(["/home", "/var", "/var/home", "/var/home/alice"], asked);
    }

    [Fact]
    public void AFolderReachedThroughALinkIntoARemoteMountIsNeverResolvedInsideIt()
    {
        var asked = new List<string>();
        var finder = new SkippedMountFinder(Table, path =>
        {
            asked.Add(path);
            return Linked(path);
        });

        var units = finder.Find(["/home/alice/nas/photos"], TestContext.Current.CancellationToken);

        Assert.Empty(units);
        Assert.Equal(["/home", "/var", "/var/home", "/var/home/alice"], asked);
    }

    [Theory]
    [InlineData("/var/home/alice/nas/photos")]
    [InlineData("../alice/nas/photos")]
    public void ALinkDirectlyIntoARemoteSubtreeIsReadWithoutLookingUpItsTarget(string target)
    {
        const string table = Table + "\n33 24 0:54 / /var/home/alice/nas/photos/inner rw - nfs4 nas:/photos-inner rw";
        var asked = new List<string>();
        var finder = new SkippedMountFinder(table, path =>
        {
            asked.Add(path);
            return path == "/var/home/alice/link" ? target : null;
        });

        var units = finder.Find(["/var/home/alice/link"], TestContext.Current.CancellationToken);

        Assert.Equal("/var/home/alice/link/inner", Assert.Single(units).Path);
        Assert.DoesNotContain(asked, path => MountTable.IsSameOrUnder("/var/home/alice/nas", path));
        Assert.Contains("/var/home/alice/link", asked);
    }

    [Theory]
    [InlineData("/mnt/nas/../local")]
    [InlineData("/mnt/nas/subdir/../../local-link")]
    public void ALinkThatLeavesARemoteMountFindsTheMountsUnderItsResolvedTarget(string target)
    {
        const string table = """
            22 1 0:21 / / rw - ext4 /dev/sda1 rw
            23 22 0:22 / /mnt/nas rw - nfs4 nas:/ rw
            24 22 0:23 / /mnt/local/share rw - nfs4 nas:/share rw
            """;
        var finder = new SkippedMountFinder(table, path =>
        {
            Assert.False(MountTable.IsSameOrUnder("/mnt/nas", path));
            return path switch
            {
                "/alias" => target,
                "/mnt/local-link" => "local",
                _ => null,
            };
        });

        var units = finder.Find(["/alias"], TestContext.Current.CancellationToken);

        Assert.Equal("/alias/share", Assert.Single(units).Path);
    }

    [Fact]
    public void ALinkOnALocalMountUnderARemoteMountStillFindsRemoteMountsAtItsTarget()
    {
        const string table = """
            22 1 0:21 / / rw - ext4 /dev/sda1 rw
            23 22 0:22 / /nas rw - nfs4 nas:/ rw
            24 23 0:21 /local /nas/local rw - ext4 /dev/sda1 rw
            25 22 0:23 / /data/photos/share rw - nfs4 nas:/share rw
            """;
        var finder = new SkippedMountFinder(table, path =>
        {
            Assert.NotEqual("/nas", path);
            return path == "/nas/local/alias" ? "/data" : null;
        });

        var unit = Assert.Single(finder.Find(["/nas/local/alias/photos"], TestContext.Current.CancellationToken));

        Assert.Equal("/nas/local/alias/photos/share", unit.Path);
        Assert.Equal(DiskSnapshotReasons.Network, unit.Reason);
    }

    [Fact]
    public void ARealSymlinkIntoAnUnavailableMountStillFindsItsNestedMount()
    {
        var directory = Directory.CreateTempSubdirectory();
        try
        {
            var remote = Path.Combine(directory.FullName, "nas");
            var link = Path.Combine(directory.FullName, "link");
            Directory.CreateSymbolicLink(link, "nas/photos");
            var table = $"24 1 0:45 / {remote} rw - nfs4 nas:/export rw\n"
                + $"25 24 0:46 / {remote}/photos/inner rw - fuse.sshfs nas:/inner rw";
            var finder = new SkippedMountFinder(table, path =>
            {
                Assert.False(MountTable.IsSameOrUnder(remote, path));
                return new FileInfo(path).LinkTarget;
            });

            Assert.Equal(link + "/inner", Assert.Single(finder.Find([link], TestContext.Current.CancellationToken)).Path);
        }
        finally
        {
            directory.Delete(true);
        }
    }

    [Fact]
    public void AMountPointThatIsNotUtf8IsLeftOut()
    {
        var entries = MountTable.Parse("40 23 0:60 / /home/alice/bad\\377name rw - nfs4 nas:/ rw\n41 23 0:61 / /home/alice/good rw - nfs4 nas:/ rw\n");

        Assert.Equal(["/home/alice/good"], entries.Select(entry => entry.MountPoint));
        Assert.Null(MountTable.Unescape([0x2f, 0xff]));
    }

    [Fact]
    public void AMountChosenAsTheFolderItselfIsNotSkipped()
    {
        var finder = new SkippedMountFinder(Table, _ => null);

        Assert.Equal(["/var/home/alice/nas/inner"], finder.Find(["/var/home/alice/nas"], TestContext.Current.CancellationToken).Select(unit => unit.Path));
        Assert.Empty(finder.Find(["/var/home/alice/drive"], TestContext.Current.CancellationToken));
    }

    [Fact]
    public void TheWholeComputerSkipsEveryRemoteMountOnce()
    {
        var finder = new SkippedMountFinder(Table, _ => null);

        var paths = finder.Find(["/"], TestContext.Current.CancellationToken).Select(unit => unit.Path).ToList();

        Assert.Equal(["/mnt/elsewhere", "/var/home/alice/nas", "/var/home/alice/drive", "/var/home/alice/photos", "/var/home/alice/My Share"], paths);
    }

    [Fact]
    public void AnUnreadableMountTableSkipsNothing()
    {
        var finder = new SkippedMountFinder(() => throw new IOException("no /proc"), _ => null);

        Assert.Empty(finder.Find(["/home/alice"], TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ThisComputersOwnMountTableReads()
    {
        Assert.SkipUnless(File.Exists(SkippedMountFinder.MountInfo), "needs /proc");
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        var units = await new SkippedMountFinder().FindAsync([home], TestContext.Current.CancellationToken);

        Assert.All(units, unit => Assert.StartsWith(home.TrimEnd('/') + "/", unit.Path, StringComparison.Ordinal));
        Assert.NotEmpty(MountTable.Parse(await File.ReadAllTextAsync(SkippedMountFinder.MountInfo, TestContext.Current.CancellationToken)));
    }

    private static string? Linked(string path) => path == "/home" ? "/var/home" : null;
}
