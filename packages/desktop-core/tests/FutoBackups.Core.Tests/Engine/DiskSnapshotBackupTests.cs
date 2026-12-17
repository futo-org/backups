using System.Globalization;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Engine;

public sealed class DiskSnapshotBackupTests : IDisposable
{
    private const string Documents = "/home/test/Documents";
    private const string Photos = "/home/test/Photos";
    private const string Summary = """{"message_type":"summary","files_new":3,"data_added":1200,"total_files_processed":10,"total_bytes_processed":5000,"snapshot_id":"abc123"}""";

    private readonly string directory = Directory.CreateTempSubdirectory("futo-snapshots-").FullName;
    private readonly FakeDiskSnapshots snapshots = new();

    public void Dispose() => Directory.Delete(directory, true);

    private string Cache => Path.Combine(directory, "restic");

    private static AppConfig Config => EngineFixture.Config with { Folders = [Documents, Photos], Excludes = [] };

    private EngineFixture Fixture(DesktopPlatform? platform = null, bool withSnapshots = true, TimeSpan? tagCorrectionTimeout = null) =>
        new(platform: platform ?? DesktopPlatform.Linux, configure: environment => environment with
        {
            CacheDirectory = Cache,
            DiskSnapshots = withSnapshots ? snapshots : null,
            TagCorrectionTimeout = tagCorrectionTimeout ?? environment.TagCorrectionTimeout,
        });

    private static DiskSnapshotProbe Probe(string path, DiskSnapshotSource source, params DiskSnapshotUnit[] nested) =>
        new(new DiskSnapshotUnit(path, source == DiskSnapshotSource.Snapshot ? "btrfs" : "ext4", source, source == DiskSnapshotSource.Snapshot ? string.Empty : "no-snapshots"), nested);

    private static string? TagOf(IReadOnlyList<string> arguments) => arguments.Select((argument, index) => (argument, index)).Where(pair => pair.argument == "--tag").Select(pair => arguments[pair.index + 1]).SingleOrDefault();

    [Fact]
    public async Task FoldersThatAreAllSnapshottedAreBackedUpThroughTheHelperAndTaggedAsSuch()
    {
        var fixture = Fixture();
        var activities = new List<EngineActivity>();

        var record = await fixture.Engine.BackupAsync(Config, activities.Add, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal("backup", request.Arguments[0]);
        Assert.Equal(DiskSnapshotTags.Full, TagOf(request.Arguments));
        Assert.Equal([Documents, Photos], request.Folders);
        Assert.Equal([Cache, Cache + "-tmp"], request.Writable);
        Assert.All(request.Writable, writable => Assert.True(Directory.Exists(writable)));
        Assert.Equal(Cache + "-tmp", request.Environment["TMPDIR"]);
        Assert.Equal("device-id-for-hardlinks", request.Environment["RESTIC_FEATURES"]);
        Assert.True(request.Environment.ContainsKey("RESTIC_PASSWORD"));
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
        Assert.Contains("forget", fixture.Restic.Commands);
        var backingUp = activities.FindIndex(activity => activity is EngineActivity.BackingUp);
        var removing = activities.FindIndex(activity => activity is EngineActivity.Finishing { Step: FinishingStep.RemovingDiskSnapshot });
        Assert.True(backingUp >= 0);
        Assert.True(removing > backingUp);
        Assert.DoesNotContain(activities.Skip(removing), activity => activity is EngineActivity.BackingUp);
    }

    [Fact]
    public async Task SomeFoldersReadLiveMakeThePartialTag()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot), Probe(Photos, DiskSnapshotSource.Live)];

        await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(DiskSnapshotTags.Partial, TagOf(Assert.Single(snapshots.Requests).Arguments));
    }

    [Fact]
    public async Task ANestedUnitReadLiveAlsoMakesThePartialTag()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, new DiskSnapshotUnit(Documents + "/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots")), Probe(Photos, DiskSnapshotSource.Snapshot)];

        await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(DiskSnapshotTags.Partial, TagOf(Assert.Single(snapshots.Requests).Arguments));
    }

    [Fact]
    public async Task WithNoFolderOnASnapshotFilesystemResticRunsDirectlyWithoutATag()
    {
        var fixture = Fixture();
        snapshots.Probe = folders => folders.Select(folder => Probe(folder, DiskSnapshotSource.Live)).ToList();

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Empty(snapshots.Requests);
        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        Assert.Null(TagOf(backup.Arguments));
        Assert.Equal("device-id-for-hardlinks", backup.Environment["RESTIC_FEATURES"]);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AnUnavailableHelperBacksUpDirectlyInTheSameAttemptAndSaysWhy(bool atProbe)
    {
        var fixture = Fixture();
        var unavailable = new DiskSnapshotsUnavailableException("unsupported", "the kernel is too old");
        if (atProbe)
        {
            snapshots.Probe = _ => throw unavailable;
        }
        else
        {
            snapshots.Backup = (_, _) => throw unavailable;
        }

        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!(Summary);
            }

            return Task.FromResult(new ResticResult(0, string.Empty, string.Empty));
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Null(TagOf(fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments));
        Assert.Equal("unsupported", fixture.Api.Logs.Single(log => log.Summary == "Failed to create disk snapshot").Data["error"]);
        Assert.Equal("disk snapshot: unsupported", fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data["error"]);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AHelperThatRefusesTheBackupFailsItWithItsReason(bool busy)
    {
        var fixture = Fixture();
        snapshots.Backup = (_, _) => throw new DiskSnapshotBackupRefusedException("polkit said no", busy);

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Equal(busy ? Text.DiskSnapshotBusy : string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, "polkit said no"), record.Message);
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
    }

    [Fact]
    public async Task ABackupTheHelperLostTrackOfFailsWithoutALiveRetry()
    {
        var fixture = Fixture();
        snapshots.Backup = (_, _) => throw new DiskSnapshotBackupLostException("the answer to StartBackup was lost");

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Equal(Text.DiskSnapshotLost, record.Message);
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task CancellingASnapshotBackupCancelsTheHelperRun()
    {
        var fixture = Fixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        snapshots.Backup = async (_, token) =>
        {
            started.SetResult();
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException("not reached");
        };

        var backingUp = fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation.Token);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await cancellation.CancelAsync();
        var record = await backingUp.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Cancelled, record.Status);
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
    }

    [Fact]
    public async Task NetworkMountsTheHelperSkipsAreExcludedAndListedAsWarningsAndKeepOldSnapshots()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [nas];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        Assert.Equal(DiskSnapshotTags.Full, TagOf(request.Arguments));
        Assert.Contains(nas.Path, request.Arguments.Select((argument, index) => argument == "--exclude" ? request.Arguments[index + 1] : null));
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal(new BackupWarning(nas.Path, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, nas.Path)), warning);
        Assert.Equal(warning.Reason, record.Message);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    public static TheoryData<string, string, string, string> LocalUnitsTheHelperSkips => new()
    {
        { "drive", "fuse.rclone", DiskSnapshotReasons.Fuse, nameof(Text.FolderSnapshotSkippedFuse) },
        { "windows", "fuseblk", DiskSnapshotReasons.Fuse, nameof(Text.FolderSnapshotSkippedFuse) },
        { "cache", "tmpfs", "no-snapshots", nameof(Text.FolderSnapshotSkippedUnread) },
        { "games", "ext4", "error", nameof(Text.FolderSnapshotSkippedUnread) },
    };

    [Theory]
    [MemberData(nameof(LocalUnitsTheHelperSkips))]
    public async Task ASkippedUnitThatIsNotOnTheNetworkIsNotCalledANetworkFolder(string name, string filesystem, string reason, string key)
    {
        var fixture = Fixture();
        var unit = new DiskSnapshotUnit(Documents + "/" + name, filesystem, DiskSnapshotSource.Skipped, reason);
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, unit), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [unit];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        Assert.Contains(unit.Path, request.Arguments.Select((argument, index) => argument == "--exclude" ? request.Arguments[index + 1] : null));
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal(new BackupWarning(unit.Path, string.Format(CultureInfo.CurrentCulture, Text.ResourceManager.GetString(key, CultureInfo.CurrentCulture)!, unit.Path)), warning);
        Assert.Equal(warning.Reason, record.Message);
        Assert.NotEqual(string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, unit.Path), warning.Reason);
    }

    public static TheoryData<string, string, string, string, string> LocalMountsInsideRemoteMounts => new()
    {
        { "nas", "nfs4", DiskSnapshotReasons.Network, nameof(Text.FolderSnapshotSkipped), "network" },
        { "drive", "fuse.mergerfs", DiskSnapshotReasons.Fuse, nameof(Text.FolderSnapshotSkippedFuse), "FUSE" },
    };

    private static DiskSnapshotUnit LocalMountInside(DiskSnapshotUnit remote) => new(remote.Path + "/disk", "ext4", DiskSnapshotSource.Skipped, remote.Reason);

    private static BackupWarning SkippedWarning(string key, string path) =>
        new(path, string.Format(CultureInfo.CurrentCulture, Text.ResourceManager.GetString(key, CultureInfo.CurrentCulture)!, path));

    [Theory]
    [MemberData(nameof(LocalMountsInsideRemoteMounts))]
    public async Task ALocalMountSkippedInsideARemoteMountIsNotCalledARemoteFolderItself(string name, string filesystem, string reason, string key, string kind)
    {
        var fixture = Fixture();
        var remote = new DiskSnapshotUnit(Documents + "/" + name, filesystem, DiskSnapshotSource.Skipped, reason);
        var local = LocalMountInside(remote);
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, remote, local), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [remote, local];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        var excludes = request.Arguments.Select((argument, index) => argument == "--exclude" ? request.Arguments[index + 1] : null).OfType<string>().ToList();
        Assert.Equal([remote.Path], excludes);
        Assert.True(Exclusions.IsExcluded(local.Path, excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal([remote.Path, local.Path], record.Warnings!.Items.Select(warning => warning.Path).ToList());
        var warning = Assert.Single(record.Warnings.Items, warning => warning.Path == local.Path);
        Assert.Equal(SkippedWarning(key, local.Path), warning);
        Assert.Equal("Not backed up: " + local.Path + " is a " + kind + " folder or is inside one.", warning.Reason);
    }

    [Theory]
    [MemberData(nameof(LocalMountsInsideRemoteMounts))]
    public async Task ALocalMountInsideAChosenRemoteFolderIsTheOnlyOneListedAndKeepsItsText(string name, string filesystem, string reason, string key, string kind)
    {
        var fixture = Fixture();
        var remote = new DiskSnapshotUnit(Documents + "/" + name, filesystem, DiskSnapshotSource.Skipped, reason);
        var local = LocalMountInside(remote);
        snapshots.Probe = folders => [Probe(Documents, DiskSnapshotSource.Snapshot, remote, local), Probe(folders[1], DiskSnapshotSource.Live)];
        snapshots.Nested = [remote, local];
        snapshots.Outcome = folder => folder == remote.Path ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;

        var record = await fixture.Engine.BackupAsync(Config with { Folders = [Documents, remote.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        var excludes = request.Arguments.Select((argument, index) => argument == "--exclude" ? request.Arguments[index + 1] : null).OfType<string>().ToList();
        Assert.Contains(local.Path, excludes);
        Assert.DoesNotContain(remote.Path, excludes);
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal(SkippedWarning(key, local.Path), warning);
        Assert.Equal("Not backed up: " + local.Path + " is a " + kind + " folder or is inside one.", warning.Reason);
        Assert.Equal(warning.Reason, record.Message);
    }

    [Fact]
    public async Task AUnitTheRunCouldNotMountIsNotCalledANetworkFolder()
    {
        var fixture = Fixture();
        var usb = new DiskSnapshotUnit(Documents + "/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, usb), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [usb with { Source = DiskSnapshotSource.Skipped, Reason = "error" }];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(new BackupWarning(usb.Path, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedUnread, usb.Path)), Assert.Single(record.Warnings!.Items));
    }

    [Fact]
    public async Task AFolderSkippedWithoutAReasonGetsTheGenericText()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Skipped : DiskSnapshotSource.Snapshot;

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(new BackupWarning(Photos, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedUnread, Photos)), Assert.Single(record.Warnings!.Items));
    }

    [Fact]
    public async Task AMountTheUserExcludedIsNeitherWarnedAboutNorStopsPruning()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [nas];

        var record = await fixture.Engine.BackupAsync(Config with { Excludes = [nas.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Warnings);
        Assert.Contains("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AMountChosenAsAFolderOfItsOwnIsNotExcludedByTheFolderAboveIt()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        var photos = new DiskSnapshotUnit(Documents + "/nas/photos", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = folders => [Probe(Documents, DiskSnapshotSource.Snapshot, nas, photos), Probe(folders[1], DiskSnapshotSource.Live)];
        snapshots.Nested = [nas, photos];

        var record = await fixture.Engine.BackupAsync(Config with { Folders = [Documents, photos.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        var excludes = request.Arguments.Select((argument, index) => argument == "--exclude" ? request.Arguments[index + 1] : null).OfType<string>().ToList();
        Assert.Equal([nas.Path + "/*", "!" + photos.Path], excludes);
        Assert.False(Exclusions.IsExcluded(photos.Path + "/holiday.jpg", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
    }

    [Fact]
    public async Task AMountSkippedWhenProbedStaysListedEvenIfTheRunReadItLive()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [nas with { Source = DiskSnapshotSource.Live }];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
    }

    [Fact]
    public async Task AProbeTheHelperRefusesFailsTheBackupRatherThanRunningItLive()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => throw new DiskSnapshotBackupRefusedException("busy", isBusy: true);

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Equal(Text.DiskSnapshotBusy, record.Message);
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
    }

    [Fact]
    public async Task ADirectRunAlsoExcludesAndListsTheMountsASnapshotRunWouldSkip()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Live, nas), Probe(Photos, DiskSnapshotSource.Live)];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        Assert.Contains(nas.Path, backup.Arguments.Select((argument, index) => argument == "--exclude" ? backup.Arguments[index + 1] : null));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
    }

    [Fact]
    public async Task FilesResticCouldNotReadFromTheSnapshotAreCollectedAsForADirectRun()
    {
        var fixture = Fixture();
        snapshots.ExitCode = ResticExitCode.CouldNotReadSource;
        snapshots.Stderr = ["""{"message_type":"error","error":{"message":"permission denied"},"during":"archival","item":"/home/test/Documents/secret.txt"}"""];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal("/home/test/Documents/secret.txt", Assert.Single(record.Warnings!.Items).Path);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task TurningDiskSnapshotsOffBacksUpDirectlyWithoutAskingTheHelper()
    {
        var fixture = Fixture();

        await fixture.Engine.BackupAsync(Config with { UsesDiskSnapshots = false }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(0, snapshots.Probes);
        Assert.Empty(snapshots.Requests);
        Assert.Contains("backup", fixture.Restic.Commands);
    }

    [Fact]
    public async Task OnlyLinuxRunsResticWithStableDeviceIds()
    {
        var linux = Fixture(withSnapshots: false);
        var windows = new EngineFixture();

        await linux.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await windows.Engine.BackupAsync(EngineFixture.Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.All(linux.Restic.Invocations, invocation => Assert.Equal("device-id-for-hardlinks", invocation.Environment["RESTIC_FEATURES"]));
        Assert.All(windows.Restic.Invocations, invocation => Assert.False(invocation.Environment.ContainsKey("RESTIC_FEATURES")));
    }

    [Fact]
    public void AnExistingFeatureListKeepsItsFlagsAndGainsTheNewOne()
    {
        var invocation = new ResticInvocation(["backup"], new Dictionary<string, string> { ["RESTIC_FEATURES"] = "safe-forget, device-id-for-hardlinks" });

        Assert.Equal("safe-forget,device-id-for-hardlinks", FeaturedRestic.WithFeatures(invocation, ["device-id-for-hardlinks"]).Environment["RESTIC_FEATURES"]);
        Assert.Equal("safe-forget,device-id-for-hardlinks,other", FeaturedRestic.WithFeatures(invocation, ["other"]).Environment["RESTIC_FEATURES"]);
    }

    [Fact]
    public async Task AMountSkippedAlongsideUnreadableFilesCountsInTheMessage()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [nas];
        snapshots.ExitCode = ResticExitCode.CouldNotReadSource;
        snapshots.Stderr = ["""{"message_type":"error","error":{"message":"permission denied"},"during":"archival","item":"/home/test/Documents/secret.txt"}"""];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(2, record.Warnings!.Total);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusCouldNotBackUpFiles, 2), record.Message);
    }

    [Fact]
    public async Task ASkippedMountIsExcludedEvenWhenAnEarlierPatternIncludedItAgain()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Live, nas), Probe(Photos, DiskSnapshotSource.Live)];

        var record = await fixture.Engine.BackupAsync(Config with { Excludes = [nas.Path, "!" + nas.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        var excludes = backup.Arguments.Select((argument, index) => argument == "--exclude" ? backup.Arguments[index + 1] : null).OfType<string>().ToList();
        Assert.True(Exclusions.IsExcluded(nas.Path, excludes, PathStyle.Unix));
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
    }

    [Fact]
    public async Task ABackupThatReadLessFromSnapshotsThanPredictedIsRetagged()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] == "tag"
            ? new ResticResult(0, """{"message_type":"changed","old_snapshot_id":"abc123","new_snapshot_id":"def456"}""" + "\n" + """{"message_type":"summary","changed_snapshots":1}""", string.Empty)
            : new ResticResult(0, string.Empty, string.Empty));

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var retag = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "tag");
        Assert.Equal(["--remove", DiskSnapshotTags.Full, "--add", DiskSnapshotTags.Partial], retag.Arguments.SkipWhile(argument => argument != "--remove").Take(4));
        Assert.Equal("abc123", retag.Arguments[^1]);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("def456", record.SnapshotId);
        Assert.Null(record.Message);
    }

    [Fact]
    public async Task ABackupThatReadNothingFromSnapshotsLosesItsTag()
    {
        var fixture = Fixture();
        snapshots.Outcome = _ => DiskSnapshotSource.Live;
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] == "tag"
            ? new ResticResult(0, """{"message_type":"changed","old_snapshot_id":"abc123","new_snapshot_id":"def456"}""", string.Empty)
            : new ResticResult(0, string.Empty, string.Empty));

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var retag = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "tag");
        Assert.Contains(DiskSnapshotTags.Full, retag.Arguments);
        Assert.DoesNotContain("--add", retag.Arguments);
        Assert.Equal("def456", record.SnapshotId);
        Assert.Null(record.Message);
    }

    private const string Retagged = """{"message_type":"changed","old_snapshot_id":"abc123","new_snapshot_id":"def456"}""";

    private const string LockFailure = """{"message_type":"exit_error","code":1,"message":"Fatal: unable to create lock"}""";

    private static string Listing(string id, string tag, string? original = null) =>
        $$"""[{"id":"{{id}}","short_id":"{{id}}","original":{{(original is null ? "null" : $"\"{original}\"")}},"time":"2026-12-15T10:00:00Z","paths":["{{Documents}}","{{Photos}}"],"hostname":"test-pc","tags":["{{tag}}"]}]""";

    private static ResticResult Listed(string id, string tag, string? original = null) => new(0, Listing(id, tag, original), string.Empty);

    private static async Task<ResticResult> StallAsync(CancellationToken token)
    {
        await Task.Delay(Timeout.Infinite, token);
        throw new InvalidOperationException("not reached");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ATagThatCouldNotBeCorrectedWarnsAndKeepsTheBackup(bool telemetry)
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] switch
        {
            "tag" => new ResticResult(1, string.Empty, LockFailure),
            "snapshots" => Listed("abc123", DiskSnapshotTags.Full),
            _ => new ResticResult(0, string.Empty, string.Empty),
        });

        var record = await fixture.Engine.BackupAsync(Config with { TelemetryConsentedAt = telemetry ? Config.TelemetryConsentedAt : null }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        AssertKeptWithUncorrectedTag(fixture, record);
    }

    [Fact]
    public async Task ATagCorrectionThatTimesOutWarnsAndKeepsTheBackup()
    {
        var fixture = Fixture(tagCorrectionTimeout: TimeSpan.FromMilliseconds(50));
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        fixture.Restic.Handler = (invocation, _, token) => invocation.Arguments[0] switch
        {
            "tag" => StallAsync(token),
            "snapshots" => Task.FromResult(Listed("abc123", DiskSnapshotTags.Full)),
            _ => Task.FromResult(new ResticResult(0, string.Empty, string.Empty)),
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        AssertKeptWithUncorrectedTag(fixture, record);
        Assert.Equal(DiskSnapshotTags.Full, fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data["snapshotTag"]);
    }

    [Fact]
    public async Task ATagCorrectionThatStallsAfterItWasSavedKeepsTheCorrectedSnapshot()
    {
        var fixture = Fixture(tagCorrectionTimeout: TimeSpan.FromMilliseconds(50));
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        var saved = false;
        fixture.Restic.Handler = (invocation, _, token) =>
        {
            switch (invocation.Arguments[0])
            {
                case "tag":
                    saved = true;
                    return StallAsync(token);
                case "snapshots":
                    return Task.FromResult(saved ? Listed("def456", DiskSnapshotTags.Partial, "abc123") : Listed("abc123", DiskSnapshotTags.Full));
                default:
                    return Task.FromResult(new ResticResult(0, string.Empty, string.Empty));
            }
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        AssertKeptWithCorrectedTag(fixture, record);
    }

    [Fact]
    public async Task ATagCorrectionCancelledAfterResticExitedKeepsTheCorrectedSnapshot()
    {
        var fixture = Fixture(tagCorrectionTimeout: TimeSpan.FromMilliseconds(50));
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        fixture.Restic.Handler = async (invocation, _, token) =>
        {
            switch (invocation.Arguments[0])
            {
                case "tag":
                    var exited = new ResticResult(0, Retagged, string.Empty);
                    await Task.Delay(Timeout.Infinite, token).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                    token.ThrowIfCancellationRequested();
                    return exited;
                case "snapshots":
                    return Listed("def456", DiskSnapshotTags.Partial, "abc123");
                default:
                    return new ResticResult(0, string.Empty, string.Empty);
            }
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        AssertKeptWithCorrectedTag(fixture, record);
    }

    [Fact]
    public async Task ATagCorrectionThatCannotBeCheckedSaysItIsUnconfirmed()
    {
        var fixture = Fixture(tagCorrectionTimeout: TimeSpan.FromMilliseconds(50));
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        fixture.Restic.Handler = (invocation, _, token) => invocation.Arguments[0] is "tag" or "snapshots"
            ? StallAsync(token)
            : Task.FromResult(new ResticResult(0, string.Empty, string.Empty));

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(Text.DiskSnapshotTagUnconfirmed, record.Message);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal("unconfirmed", fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data["snapshotTag"]);
        Assert.Equal("cancelled", fixture.Api.Logs.Single(log => log.Summary == "Failed to correct disk snapshot tag").Data["check"]);
    }

    [Fact]
    public async Task UnreadableFilesAndAnUncorrectedTagAreBothShown()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        snapshots.ExitCode = ResticExitCode.CouldNotReadSource;
        snapshots.Stderr = ["""{"message_type":"error","error":{"message":"permission denied"},"during":"archival","item":"/home/test/Documents/secret.txt"}"""];
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] switch
        {
            "tag" => new ResticResult(1, string.Empty, LockFailure),
            "snapshots" => Listed("abc123", DiskSnapshotTags.Full),
            _ => new ResticResult(0, string.Empty, string.Empty),
        });

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(1, record.Warnings!.Total);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTagAlsoNotCorrected, Text.StatusCouldNotBackUpOneFile), record.Message);
    }

    [Fact]
    public async Task AFailedPruneDoesNotHideAnUncorrectedTag()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        var lockFailed = new ResticResult(1, string.Empty, LockFailure);
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] switch
        {
            "tag" or "forget" => lockFailed,
            "snapshots" => Listed("abc123", DiskSnapshotTags.Full),
            _ => new ResticResult(0, string.Empty, string.Empty),
        });

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        var pruneFailed = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, ResticCommand.FailureMessage(lockFailed));
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTagAlsoNotCorrected, pruneFailed), record.Message);
        var status = StatusSummary.For(new StatusInput(null, false, null, null, Config.Folders, record, false, false, false, "48 GB"));
        Assert.True(status.NeedsAttention);
        Assert.Contains(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTagAlsoNotCorrected, string.Empty), status.Subtitle, StringComparison.Ordinal);
    }

    private static void AssertKeptWithCorrectedTag(EngineFixture fixture, RunRecord record)
    {
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("def456", record.SnapshotId);
        Assert.Null(record.Message);
        Assert.Equal(DiskSnapshotTags.Partial, fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data["snapshotTag"]);
        Assert.DoesNotContain(fixture.Api.Logs, log => log.Summary == "Failed to correct disk snapshot tag");
    }

    private static void AssertKeptWithUncorrectedTag(EngineFixture fixture, RunRecord record)
    {
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(Text.DiskSnapshotTagNotCorrected, record.Message);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal(3, record.FilesNew);
        Assert.Contains("forget", fixture.Restic.Commands);
        var status = StatusSummary.For(new StatusInput(null, false, null, null, Config.Folders, record, false, false, false, "48 GB"));
        Assert.True(status.NeedsAttention);
        Assert.Equal(Text.DiskSnapshotTagNotCorrected, status.Subtitle);
    }

    [Fact]
    public async Task ABackupThatReadWhatWasPredictedKeepsItsTagWithoutRetagging()
    {
        var fixture = Fixture();

        await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.DoesNotContain("tag", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AChosenMountTheHelperMaskedInsideAParentSnapshotIsStillListed()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = folders => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(folders[1], DiskSnapshotSource.Live)];
        snapshots.Nested = [nas];
        snapshots.Outcome = folder => folder == nas.Path ? DiskSnapshotSource.Skipped : DiskSnapshotSource.Snapshot;

        var record = await fixture.Engine.BackupAsync(Config with { Folders = [Documents, nas.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AChosenFolderTheHelperSkippedIsListedAndKeepsOldSnapshots()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Skipped : DiskSnapshotSource.Snapshot;

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(Photos, Assert.Single(record.Warnings!.Items).Path);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task AWriteOnceBackupIsNeitherTaggedNorRetaggedSinceItsTagCouldNotBeCorrected()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;

        var record = await fixture.Engine.BackupAsync(Config with { WriteOnce = true }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Null(TagOf(Assert.Single(snapshots.Requests).Arguments));
        Assert.DoesNotContain("tag", fixture.Restic.Commands);
        Assert.Equal("abc123", record.SnapshotId);
    }

    [Fact]
    public async Task AnExcludedLiveMountDoesNotMakeTheBackupPartial()
    {
        var fixture = Fixture();
        var usb = new DiskSnapshotUnit(Documents + "/usb", "ext4", DiskSnapshotSource.Live, "no-snapshots");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, usb), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [usb];

        await fixture.Engine.BackupAsync(Config with { Excludes = [usb.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(DiskSnapshotTags.Full, TagOf(Assert.Single(snapshots.Requests).Arguments));
        Assert.DoesNotContain("tag", fixture.Restic.Commands);
    }

    [Fact]
    public async Task CancellingWhileTheTagIsCorrectedKeepsTheBackupInTheRecord()
    {
        var fixture = Fixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        fixture.Restic.Handler = async (invocation, _, _) =>
        {
            if (invocation.Arguments[0] != "tag") return new ResticResult(0, string.Empty, string.Empty);
            await cancellation.CancelAsync();
            return new ResticResult(0, """{"message_type":"changed","old_snapshot_id":"abc123","new_snapshot_id":"def456"}""", string.Empty);
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation.Token);

        Assert.Equal("def456", record.SnapshotId);
        Assert.Equal(3, record.FilesNew);
    }

    [Fact]
    public async Task AnExclusionInsideAChosenFolderOnASkippedMountStillApplies()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        var photos = Documents + "/nas/photos";
        snapshots.Probe = folders => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(folders[1], DiskSnapshotSource.Live)];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, photos], Excludes = [photos + "/private"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        var excludes = request.Arguments.Select((argument, index) => argument == "--exclude" ? request.Arguments[index + 1] : null).OfType<string>().ToList();
        Assert.True(Exclusions.IsExcluded(photos + "/private/diary.txt", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(photos + "/holiday.jpg", excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task CancellingWhileTheSnapshotIsRemovedKeepsTheCommittedBackup()
    {
        var fixture = Fixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        snapshots.Backup = async (request, _) =>
        {
            request.OnStdoutLine(Summary);
            request.OnCleanupStarted();
            await cancellation.CancelAsync();
            return new DiskSnapshotRun(0, request.Folders.Select(folder => new DiskSnapshotUnit(folder, "btrfs", DiskSnapshotSource.Snapshot)).ToList(), []);
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation.Token);

        Assert.NotEqual(BackupStatus.Cancelled, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
    }

    [Fact]
    public async Task AHelperRunCancelledBeforeResticFinishedIsCancelled()
    {
        var fixture = Fixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        snapshots.Backup = async (request, _) =>
        {
            await cancellation.CancelAsync();
            return new DiskSnapshotRun(130, [], []);
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation.Token);

        Assert.Equal(BackupStatus.Cancelled, record.Status);
    }

    private sealed class FakeDiskSnapshots : IDiskSnapshotBackups
    {
        public int Probes { get; private set; }

        public List<DiskSnapshotRequest> Requests { get; } = [];

        public Func<IReadOnlyList<string>, IReadOnlyList<DiskSnapshotProbe>> Probe { get; set; } =
            folders => folders.Select(folder => DiskSnapshotBackupTests.Probe(folder, DiskSnapshotSource.Snapshot)).ToList();

        public Func<DiskSnapshotRequest, CancellationToken, Task<DiskSnapshotRun>>? Backup { get; set; }

        public int ExitCode { get; set; }

        public IReadOnlyList<string> Stderr { get; set; } = [];

        public IReadOnlyList<DiskSnapshotUnit> Nested { get; set; } = [];

        public Func<string, DiskSnapshotSource> Outcome { get; set; } = _ => DiskSnapshotSource.Snapshot;

        public Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
        {
            Probes++;
            return Task.FromResult(Probe(folders));
        }

        public Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation)
        {
            Requests.Add(request);
            if (Backup is { } backup) return backup(request, cancellation);
            request.OnStdoutLine("""{"message_type":"status","percent_done":0.5,"total_bytes":10,"bytes_done":5}""");
            request.OnStdoutLine(Summary);
            foreach (var line in Stderr)
            {
                request.OnStderrLine(line);
            }

            request.OnCleanupStarted();
            return Task.FromResult(new DiskSnapshotRun(ExitCode, request.Folders.Select(folder => new DiskSnapshotUnit(folder, "btrfs", Outcome(folder))).ToList(), Nested));
        }
    }
}
