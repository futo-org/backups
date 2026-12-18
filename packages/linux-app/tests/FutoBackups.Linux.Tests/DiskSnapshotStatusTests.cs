using System.Globalization;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Mounts;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class DiskSnapshotStatusTests : IAsyncLifetime
{
    private const string Home = "/home/sam";
    private const string Documents = Home + "/Documents";
    private const string Pictures = Home + "/Pictures";
    private const string Videos = Home + "/Videos";

    private static readonly DiskSnapshotUnit Nas = new(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
    private static readonly DiskSnapshotUnit Drive = new(Documents + "/drive", "fuse.rclone", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse);

    private readonly string directory = Directory.CreateTempSubdirectory("futo-disk-snapshots-").FullName;
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");
    private readonly List<AppModel> models = [];

    public DiskSnapshotStatusTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    public static TheoryData<DiskSnapshotUnit, string> FolderLines => new()
    {
        { new(Documents, "btrfs", DiskSnapshotSource.Snapshot), Text.FolderSnapshotRead },
        { new(Documents, "ext4", DiskSnapshotSource.Live, "no-snapshots"), string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "ext4") },
        { new(Documents, "xfs", DiskSnapshotSource.Live, "pool-full", "thin pool vg0/pool is 85% full"), string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotPoolFull, "85") },
        { new(Documents, "btrfs", DiskSnapshotSource.Live, "qgroups", "quota groups are enabled"), Text.FolderSnapshotQuotas },
        { new(Documents, "nfs4", DiskSnapshotSource.Live, DiskSnapshotReasons.Network), string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotNetworkLive, "~/Documents") },
        { new(Documents, "fuse.rclone", DiskSnapshotSource.Live, DiskSnapshotReasons.Fuse), string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "fuse.rclone") },
        { new(Documents, "btrfs", DiskSnapshotSource.Live, "swapfile", "an active swapfile"), Text.FolderSnapshotNotPossible },
        { new(Documents, string.Empty, DiskSnapshotSource.Live, "error", "permission denied"), Text.FolderSnapshotNotPossible },
    };

    [Theory]
    [MemberData(nameof(FolderLines))]
    public void EachFolderSaysHowItIsRead(DiskSnapshotUnit folder, string text) =>
        Assert.Equal(text, DiskSnapshotStatus.FolderLine(folder, Home).Text);

    [Fact]
    public void SkippedMountsUnderAFolderAreListedUpToThreeThenCounted()
    {
        DiskSnapshotUnit[] skipped =
        [
            Nas,
            Drive,
            new(Documents + "/scratch", "tmpfs", DiskSnapshotSource.Skipped, "no-snapshots"),
            new(Documents + "/excluded", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network),
            new(Documents + "/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots"),
            new(Documents + "/share", "cifs", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network),
            new(Documents + "/more", "cifs", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network),
        ];

        var lines = DiskSnapshotStatus.Lines(Documents, new DiskSnapshotProbe(new(Documents, "btrfs", DiskSnapshotSource.Snapshot), skipped), [], [Documents], [Documents + "/excluded"], Home);

        Assert.Equal(
        [
            new SnapshotLine(SnapshotLineKind.Snapshot, Text.FolderSnapshotRead),
            new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas")),
            new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedFuse, "~/Documents/drive")),
            new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedUnread, "~/Documents/scratch")),
            new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotMore, 2), HasIcon: false),
        ],
        lines);
    }

    [Fact]
    public void WithoutAProbeOnlyTheMountsUnderTheFolderAreListed()
    {
        var lines = DiskSnapshotStatus.Lines(Pictures, null, [Nas, Drive], [Documents, Pictures], [], Home);

        Assert.Empty(lines);
        Assert.Equal(2, DiskSnapshotStatus.Lines(Documents, null, [Nas, Drive], [Documents, Pictures], [], Home).Count);
    }

    [Fact]
    public void SettingsGroupsGatherFoldersByFilesystemAndStatus()
    {
        DiskSnapshotProbe[] probes =
        [
            new(new(Documents, "btrfs", DiskSnapshotSource.Snapshot), [Nas, Drive]),
            new(new(Pictures, "btrfs", DiskSnapshotSource.Snapshot), []),
            new(new(Videos, "ext4", DiskSnapshotSource.Live, "no-snapshots"), []),
        ];

        var groups = DiskSnapshotStatus.GroupsOf(probes, [], [Documents, Pictures, Videos], []);

        Assert.Equal(
        [
            ("btrfs", SnapshotLineKind.Snapshot, Text.FolderSnapshotRead + "\n~/Documents, ~/Pictures"),
            ("ext4", SnapshotLineKind.Live, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "ext4") + "\n~/Videos"),
            ("nfs4", SnapshotLineKind.Skipped, Text.SettingsDiskSnapshotsSkippedNetwork + "\n~/Documents/nas"),
            ("fuse.rclone", SnapshotLineKind.Skipped, Text.SettingsDiskSnapshotsSkippedFuse + "\n~/Documents/drive"),
        ],
        groups.Select(group => (group.Filesystem, group.Kind, group.Subtitle(Home))));
    }

    [Fact]
    public void SettingsGroupsShowNestedUnitsReadDifferentlyFromTheFolderAroundThem()
    {
        DiskSnapshotProbe[] probes =
        [
            new(new(Documents, "btrfs", DiskSnapshotSource.Snapshot),
            [
                new(Documents + "/games", "ext4", DiskSnapshotSource.Live, "no-snapshots"),
                new(Documents + "/vm", "btrfs", DiskSnapshotSource.Snapshot),
                new(Documents + "/swap", "btrfs", DiskSnapshotSource.Live, "swapfile"),
                new(Documents + "/old", "ext4", DiskSnapshotSource.Live, "no-snapshots"),
            ]),
        ];

        var groups = DiskSnapshotStatus.GroupsOf(probes, [], [Documents], [Documents + "/old"]);

        Assert.Equal(
        [
            ("btrfs", SnapshotLineKind.Snapshot, Text.FolderSnapshotRead + "\n~/Documents"),
            ("ext4", SnapshotLineKind.Live, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "ext4") + "\n~/Documents/games"),
            ("btrfs", SnapshotLineKind.Live, Text.FolderSnapshotNotPossible + "\n~/Documents/swap"),
        ],
        groups.Select(group => (group.Filesystem, group.Kind, group.Subtitle(Home))));
    }

    [Fact]
    public void ANestedMountEveryBackupSkipsIsNotAlsoShownAsReadAsItIs()
    {
        DiskSnapshotProbe[] probes =
        [
            new(new(Documents, "ext4", DiskSnapshotSource.Live, "no-snapshots"), [Nas with { Source = DiskSnapshotSource.Live }, new(Nas.Path + "/inner", "ext4", DiskSnapshotSource.Live, "no-snapshots")]),
            new(new(Nas.Path + "/photos", "nfs4", DiskSnapshotSource.Live, DiskSnapshotReasons.Network), [new(Nas.Path + "/photos/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots")]),
        ];

        var groups = DiskSnapshotStatus.GroupsOf(probes, [Nas], [Documents, Nas.Path + "/photos"], []);

        Assert.Equal(
        [
            ("ext4", SnapshotLineKind.Live, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "ext4") + "\n~/Documents, ~/Documents/nas/photos/usb"),
            ("nfs4", SnapshotLineKind.Live, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "nfs4") + "\n~/Documents/nas/photos"),
            ("nfs4", SnapshotLineKind.Skipped, Text.SettingsDiskSnapshotsSkippedNetwork + "\n~/Documents/nas"),
        ],
        groups.Select(group => (group.Filesystem, group.Kind, group.Subtitle(Home))));
    }

    [Fact]
    public void ANestedUnitInsideAnotherNestedUnitIsComparedWithTheNearestOne()
    {
        DiskSnapshotProbe[] probes =
        [
            new(new(Documents, "btrfs", DiskSnapshotSource.Snapshot),
            [
                new(Documents + "/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots"),
                new(Documents + "/usb/inner", "ext4", DiskSnapshotSource.Live, "no-snapshots"),
                new(Documents + "/usb/pool", "btrfs", DiskSnapshotSource.Snapshot),
            ]),
            new(new(Documents + "/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots"), []),
        ];

        var groups = DiskSnapshotStatus.GroupsOf(probes, [], [Documents, Documents + "/usb"], []);

        Assert.Equal(
        [
            ("btrfs", SnapshotLineKind.Snapshot, Text.FolderSnapshotRead + "\n~/Documents, ~/Documents/usb/pool"),
            ("ext4", SnapshotLineKind.Live, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "ext4") + "\n~/Documents/usb"),
        ],
        groups.Select(group => (group.Filesystem, group.Kind, group.Subtitle(Home))));
    }

    [Fact]
    public async Task AsManyFoldersAsASnapshotBackupTakesAreAllReadFromSnapshots()
    {
        var folders = Enumerable.Range(0, MostFolders).Select(index => $"{Home}/Folder{index}").ToList();
        var model = await ModelAsync(folders);
        using var status = Status(model, new FakeSnapshots(Btrfs), new FakeMounts([]));

        status.Refresh();
        await status.Pending;

        Assert.All(folders, folder => Assert.Equal([Text.FolderSnapshotRead], status.LinesFor(folder).Select(line => line.Text)));
        Assert.False(status.ShowsHelperProblem);
        Assert.False(status.IsOverCapacity);
    }

    [Fact]
    public async Task MoreFoldersThanASnapshotBackupTakesAreAllReadAsTheyAreAndSettingsSaysWhy()
    {
        var folders = Enumerable.Range(0, MostFolders + 1).Select(index => $"{Home}/Folder{index}").ToList();
        var model = await ModelAsync(folders);
        using var status = Status(model, new FakeSnapshots(Btrfs), new FakeMounts([]));

        status.Refresh();
        await status.Pending;

        var line = string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotTooManyFolders, MostFolders);
        Assert.All(folders, folder => Assert.Equal([line], status.LinesFor(folder).Select(shown => shown.Text)));
        Assert.DoesNotContain(status.Groups, group => group.Kind == SnapshotLineKind.Snapshot);
        Assert.Equal(("btrfs", SnapshotLineKind.Live, line), Assert.Single(status.Groups.Select(group => (group.Filesystem, group.Kind, group.Status))));
        Assert.Equal(SnapshotHelperState.Ready, status.Helper);
        Assert.True(status.IsOverCapacity);
        Assert.True(status.ShowsHelperProblem);
        Assert.True(status.CanToggle);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTooManyFolders, MostFolders), status.HelperProblem);
    }

    [Fact]
    public async Task MoreFoldersThanASnapshotBackupTakesStillListNetworkMountsButReadTheMountsOnlyASnapshotHides()
    {
        List<string> folders = [Documents, .. Enumerable.Range(0, MostFolders).Select(index => $"{Home}/Folder{index}")];
        var scratch = new DiskSnapshotUnit(Documents + "/scratch", "tmpfs", DiskSnapshotSource.Skipped, DiskSnapshotStatus.NoSnapshots);
        var model = await ModelAsync(folders);
        using var status = Status(model, new FakeSnapshots(asked => [.. asked.Select(folder => new DiskSnapshotProbe(new(folder, "btrfs", DiskSnapshotSource.Snapshot), folder == Documents ? [scratch, Nas] : []))]), new FakeMounts([]));

        status.Refresh();
        await status.Pending;

        var line = string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotTooManyFolders, MostFolders);
        Assert.Equal([line, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas")], status.LinesFor(Documents).Select(shown => shown.Text));
        Assert.Contains(status.Groups, group => (group.Filesystem, group.Kind, group.Status) == ("tmpfs", SnapshotLineKind.Live, line));
        Assert.DoesNotContain(status.Groups, group => group.Kind == SnapshotLineKind.Skipped && group.Folders.Contains(scratch.Path));
    }

    [Fact]
    public async Task AReadyHelperGivesEveryFolderItsLines()
    {
        var model = await ModelAsync();
        var snapshots = new FakeSnapshots(folders => [.. folders.Select(folder => new DiskSnapshotProbe(new(folder, "btrfs", DiskSnapshotSource.Snapshot), folder == Documents ? [Nas] : []))]);
        using var status = Status(model, snapshots, new FakeMounts([Drive]));

        status.Refresh();
        await status.Pending;

        Assert.Equal(SnapshotHelperState.Ready, status.Helper);
        Assert.Equal([Documents, Pictures], Assert.Single(snapshots.Asked));
        Assert.Equal(
        [
            Text.FolderSnapshotRead,
            string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas"),
            string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedFuse, "~/Documents/drive"),
        ],
        status.LinesFor(Documents).Select(line => line.Text));
        Assert.False(status.ShowsHelperProblem);
        Assert.True(status.HasRead);
    }

    [Theory]
    [InlineData(DiskSnapshotFailures.HelperMissing, SnapshotHelperState.Missing)]
    [InlineData(DiskSnapshotFailures.HelperOutdated, SnapshotHelperState.Outdated)]
    [InlineData(DiskSnapshotFailures.Unsupported, SnapshotHelperState.Unsupported)]
    public async Task AHelperThatCannotSnapshotShowsItsProblemAndOnlyTheSkippedMounts(string code, SnapshotHelperState state)
    {
        var model = await ModelAsync();
        using var status = Status(model, new FakeSnapshots(_ => throw new DiskSnapshotsUnavailableException(code, "no")), new FakeMounts([Nas]));

        status.Refresh();
        await status.Pending;

        Assert.Equal(state, status.Helper);
        Assert.True(status.ShowsHelperProblem);
        Assert.NotEmpty(status.HelperProblem);
        Assert.Equal([new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas"))], status.LinesFor(Documents));
        Assert.Empty(status.LinesFor(Pictures));
        Assert.Equal(["nfs4"], status.Groups.Select(group => group.Filesystem));
        Assert.True(status.CanToggle);
    }

    [Fact]
    public async Task AHelperThatFailsToProbeShowsWhy()
    {
        var model = await ModelAsync();
        using var status = Status(model, new FakeSnapshots(_ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, "the snapshot journal is unreadable")), new FakeMounts([]));

        status.Refresh();
        await status.Pending;

        Assert.Equal(SnapshotHelperState.Failing, status.Helper);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, "the snapshot journal is unreadable"), status.HelperProblem);
        Assert.Empty(status.LinesFor(Documents));
    }

    [Fact]
    public async Task AMountOnlyThisComputerShowsIsListedBesideTheProbesOwn()
    {
        var model = await ModelAsync();
        var snapshots = new FakeSnapshots(folders => [.. folders.Select(folder => new DiskSnapshotProbe(new(folder, "btrfs", DiskSnapshotSource.Snapshot), folder == Documents ? [Nas] : []))]);
        using var status = Status(model, snapshots, new FakeMounts([Nas, Drive]));

        status.Refresh();
        await status.Pending;

        Assert.Equal(
        [
            Text.FolderSnapshotRead,
            string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas"),
            string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedFuse, "~/Documents/drive"),
        ],
        status.LinesFor(Documents).Select(line => line.Text));
    }

    [Fact]
    public async Task WithTheSettingOffTheFoldersAreProbedButShowOnlyTheSkippedMounts()
    {
        var model = await ModelAsync();
        model.SetDiskSnapshots(false);
        var snapshots = new FakeSnapshots(folders => [.. folders.Select(folder =>
            new DiskSnapshotProbe(new(folder, "btrfs", DiskSnapshotSource.Snapshot), folder == Documents ? [Nas] : []))]);
        using var status = Status(model, snapshots, new FakeMounts([Nas]));

        status.Refresh();
        await status.Pending;

        Assert.Equal([Documents, Pictures], Assert.Single(snapshots.Asked));
        Assert.False(status.IsEnabled);
        Assert.True(status.CanToggle);
        Assert.Equal(new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas")),
            Assert.Single(status.LinesFor(Documents)));
        Assert.Empty(status.LinesFor(Pictures));
        var skipped = Assert.Single(status.Groups);
        Assert.Equal(SnapshotLineKind.Skipped, skipped.Kind);
        Assert.Equal([Nas.Path], skipped.Folders);
    }

    [Fact]
    public async Task WithTheSettingOffAMissingHelperStillShowsSkippedMounts()
    {
        var model = await ModelAsync();
        model.SetDiskSnapshots(false);
        var snapshots = new FakeSnapshots(_ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "no"));
        using var status = Status(model, snapshots, new FakeMounts([Nas]));

        status.Refresh();
        await status.Pending;

        Assert.Equal([Documents, Pictures], Assert.Single(snapshots.Asked));
        Assert.False(status.IsEnabled);
        Assert.False(status.CanToggle);
        Assert.Single(status.LinesFor(Documents));
    }

    [Fact]
    public async Task WithTheSettingOffAKernelTooOldForTheChosenFoldersKeepsTheSwitchOff()
    {
        var model = await ModelAsync();
        model.SetDiskSnapshots(false);
        var snapshots = new FakeSnapshots(folders => folders.Count > 0 ? throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.Unsupported, "the kernel is too old") : []);
        using var status = Status(model, snapshots, new FakeMounts([Nas]));

        status.Refresh();
        await status.Pending;

        Assert.Equal(SnapshotHelperState.Unsupported, status.Helper);
        Assert.True(status.ShowsHelperProblem);
        Assert.False(status.CanToggle);
        Assert.Equal([new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas"))], status.LinesFor(Documents));
    }

    [Fact]
    public async Task WithTheSettingOffAHelperThatCannotSnapshotKeepsTheSwitchOff()
    {
        var model = await ModelAsync();
        model.SetDiskSnapshots(false);
        var snapshots = new FakeSnapshots(_ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, "the snapshot journal is unreadable"));
        using var status = Status(model, snapshots, new FakeMounts([]));

        status.Refresh();
        await status.Pending;

        Assert.Equal(SnapshotHelperState.Failing, status.Helper);
        Assert.False(status.CanToggle);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AFolderProbeStuckOnAMountGivesUpAndStillChecksTheHelper(bool enabled)
    {
        var model = await ModelAsync();
        model.SetDiskSnapshots(enabled);
        var snapshots = new StuckOpeningFolders();
        using var status = new DiskSnapshotStatus(model, snapshots, new FakeMounts([Nas]), (_, _) => Task.CompletedTask, TimeSpan.FromMilliseconds(50));

        status.Refresh();
        await status.Pending.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal([[Documents, Pictures], []], snapshots.Asked);
        Assert.Equal(SnapshotHelperState.Ready, status.Helper);
        Assert.True(status.CanToggle);
        Assert.Equal([new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, "~/Documents/nas"))], status.LinesFor(Documents));
    }

    [Fact]
    public async Task AProbeThatFindsNothingNewLeavesTheGroupsAsTheyWere()
    {
        var model = await ModelAsync();
        using var status = Status(model, new FakeSnapshots(Btrfs), new FakeMounts([Nas]));
        status.Refresh();
        await status.Pending;
        var shown = status.Groups;
        var changes = 0;
        status.PropertyChanged += (_, args) => changes += args.PropertyName == nameof(DiskSnapshotStatus.Groups) ? 1 : 0;

        status.Refresh();
        await status.Pending;

        Assert.Same(shown, status.Groups);
        Assert.Equal(0, changes);
    }

    [Fact]
    public async Task ChangesCloseTogetherProbeOnceAndChosenFoldersRefreshByThemselves()
    {
        var model = await ModelAsync();
        var snapshots = new FakeSnapshots(folders => [.. folders.Select(folder => new DiskSnapshotProbe(new(folder, "ext4", DiskSnapshotSource.Live, "no-snapshots"), []))]);
        var paused = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var status = new DiskSnapshotStatus(model, snapshots, new FakeMounts([]), (_, _) => paused.Task);

        status.Refresh();
        status.Refresh();
        status.Refresh();
        paused.SetResult();
        await status.Pending;
        model.UpdateConfig(config => config with { Folders = [Videos] });
        await status.Pending;

        Assert.Equal(2, snapshots.Asked.Count);
        Assert.Equal([Documents, Pictures], snapshots.Asked[0]);
        Assert.Equal([Videos], snapshots.Asked[1]);
        Assert.Single(status.LinesFor(Videos));
    }

    [Fact]
    public async Task NewlinesInFolderNamesDoNotHideAChangeToTheSelection()
    {
        string[] folders = ["/home/a", "/home/b"];
        var model = await ModelAsync([string.Join('\n', folders)]);
        var snapshots = new FakeSnapshots(Btrfs);
        using var status = Status(model, snapshots, new FakeMounts([]));
        status.Refresh();
        await status.Pending;

        model.UpdateConfig(config => config with { Folders = folders });
        await status.Pending;

        Assert.Equal(folders, Assert.Single(status.Groups).Folders);
        Assert.All(folders, folder => Assert.Single(status.LinesFor(folder)));
    }

    [Fact]
    public async Task NewlinesInExclusionsDoNotHideAChangeToThePatterns()
    {
        var model = await ModelAsync([Documents]);
        string[] excludes = [Nas.Path, Documents + "/other"];
        model.UpdateConfig(config => config with { Excludes = [string.Join('\n', excludes)] });
        using var status = Status(model, new FakeSnapshots(Btrfs), new FakeMounts([Nas]));
        status.Refresh();
        await status.Pending;
        Assert.Equal(2, status.LinesFor(Documents).Count);

        model.UpdateConfig(config => config with { Excludes = excludes });
        await status.Pending;

        Assert.Single(status.LinesFor(Documents));
    }

    [Fact]
    public async Task TheStatusFollowsAFakeHelperOnAPrivateBus()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new HelperDiskSnapshotsTests.Folders();
        var btrfs = folders.Real("btrfs");
        var zfs = folders.Real("zfs");
        var ext4 = folders.Real("ext4");
        await using var session = await HelperDiskSnapshotsTests.Session.StartAsync(new FakeSnapshotHelper
        {
            ProbeRows =
            [
                new FolderProbe(string.Empty, "btrfs", "btrfs", true, string.Empty, string.Empty,
                [
                    new NestedProbe(btrfs + "/nas", "nfs4", "none", false, "skipped", "network", "network filesystem"),
                    new NestedProbe(btrfs + "/drive", "fuse.rclone", "none", false, "skipped", "fuse", "FUSE filesystem"),
                    new NestedProbe(btrfs + "/games", "ext4", "none", false, "live", "no-snapshots", "ext4 has no disk snapshots"),
                ]),
                new FolderProbe(string.Empty, "zfs", "zfs", true, string.Empty, string.Empty, []),
                new FolderProbe(string.Empty, "ext4", "none", false, "no-snapshots", "ext4 has no disk snapshots", []),
            ],
        });
        var model = await ModelAsync([btrfs, zfs, ext4]);
        using var status = new DiskSnapshotStatus(model, session.Snapshots, new SkippedMountFinder(string.Empty, _ => null), (_, _) => Task.CompletedTask);

        status.Refresh();
        await status.Pending;

        Assert.Equal(SnapshotHelperState.Ready, status.Helper);
        Assert.Equal(
        [
            Text.FolderSnapshotRead,
            string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, btrfs + "/nas"),
            string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedFuse, btrfs + "/drive"),
        ],
        status.LinesFor(btrfs).Select(line => line.Text));
        Assert.Equal([Text.FolderSnapshotRead], status.LinesFor(zfs).Select(line => line.Text));
        Assert.Equal([string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, "ext4")], status.LinesFor(ext4).Select(line => line.Text));
        Assert.Equal(["btrfs", "zfs", "ext4", "nfs4", "fuse.rclone"], status.Groups.Select(group => group.Filesystem));
        Assert.Equal([ext4, btrfs + "/games"], status.Groups.Single(group => group.Filesystem == "ext4").Folders);
    }

    [Fact]
    public async Task AMissingHelperOnAPrivateBusFallsBackToTheMountTable()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new HelperDiskSnapshotsTests.Folders();
        var home = folders.Real("home");
        await using var session = await HelperDiskSnapshotsTests.Session.StartAsync(null);
        var model = await ModelAsync([home]);
        var table = $"22 1 0:21 / / rw - ext4 /dev/sda1 rw\n24 22 0:45 / {home}/nas rw - nfs4 nas:/export rw\n";
        using var status = new DiskSnapshotStatus(model, session.Snapshots, new SkippedMountFinder(table, _ => null), (_, _) => Task.CompletedTask);

        status.Refresh();
        await status.Pending;

        Assert.Equal(SnapshotHelperState.Missing, status.Helper);
        Assert.Equal([string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, home + "/nas")], status.LinesFor(home).Select(line => line.Text));
    }

    private static DiskSnapshotStatus Status(AppModel model, IDiskSnapshotBackups snapshots, ISkippedMounts mounts) => new(model, snapshots, mounts, (_, _) => Task.CompletedTask);

    private async Task<AppModel> ModelAsync(IReadOnlyList<string>? folders = null)
    {
        var model = MockServices.Model(new StubPlatform(Home));
        models.Add(model);
        await model.StartAsync();
        model.UpdateConfig(config => config with { Folders = folders ?? [Documents, Pictures], Excludes = [], UsesDiskSnapshots = true });
        return model;
    }

    private static IReadOnlyList<DiskSnapshotProbe> Btrfs(IReadOnlyList<string> folders) => [.. folders.Select(folder => new DiskSnapshotProbe(new(folder, "btrfs", DiskSnapshotSource.Snapshot), []))];

    private const int MostFolders = SnapshotHelper.MaxDirectoriesPerBackup - DiskSnapshotCapacity.Writable;

    private sealed class FakeSnapshots(Func<IReadOnlyList<string>, IReadOnlyList<DiskSnapshotProbe>> probe) : IDiskSnapshotBackups
    {
        public int MostDirectories => SnapshotHelper.MaxDirectoriesPerBackup;

        public List<IReadOnlyList<string>> Asked { get; } = [];

        public Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
        {
            lock (Asked)
            {
                Asked.Add(folders);
            }

            return Task.FromResult(probe(folders));
        }

        public Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation) => throw new NotSupportedException();
    }

    private sealed class StuckOpeningFolders : IDiskSnapshotBackups
    {
        public int MostDirectories => SnapshotHelper.MaxDirectoriesPerBackup;

        public List<IReadOnlyList<string>> Asked { get; } = [];

        public async Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
        {
            lock (Asked)
            {
                Asked.Add(folders);
            }

            if (folders.Count > 0)
            {
                await Task.Delay(Timeout.Infinite, cancellation);
            }

            return [];
        }

        public Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation) => throw new NotSupportedException();
    }

    private sealed class FakeMounts(IReadOnlyList<DiskSnapshotUnit> units) : ISkippedMounts
    {
        public Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation) => Task.FromResult(units);
    }
}
