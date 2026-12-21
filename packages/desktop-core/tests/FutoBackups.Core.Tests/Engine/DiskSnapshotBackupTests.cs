using System.ComponentModel;
using System.Globalization;
using System.Text;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Core.Util;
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

    private static DiskSnapshotsWorked Worked => new(DateTimeOffset.UnixEpoch, Config.Folders);

    private readonly FakeSkippedMounts mounts = new();

    // Read while each direct backup runs, since its exclude file is deleted once restic exits
    private readonly List<IReadOnlyList<string>> backupExcludes = [];

    private EngineFixture Fixture(DesktopPlatform? platform = null, bool withSnapshots = true, TimeSpan? tagCorrectionTimeout = null) =>
        new(platform: platform ?? DesktopPlatform.Linux, configure: environment => environment with
        {
            Restic = new ExcludeReadingRestic(environment.Restic, backupExcludes),
            CacheDirectory = Cache,
            DiskSnapshots = withSnapshots ? snapshots : null,
            SkippedMounts = mounts,
            TagCorrectionTimeout = tagCorrectionTimeout ?? environment.TagCorrectionTimeout,
        });

    private static List<string> ExcludesOf(IReadOnlyList<string> arguments) =>
        arguments.Select((argument, index) => argument == "--exclude" ? arguments[index + 1] : null).OfType<string>().ToList();

    private static DiskSnapshotUnit Rclone => new(Documents + "/drive", "fuse.rclone", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse);

    private static DiskSnapshotProbe Probe(string path, DiskSnapshotSource source, params DiskSnapshotUnit[] nested) =>
        new(new DiskSnapshotUnit(path, source == DiskSnapshotSource.Snapshot ? "btrfs" : "ext4", source, source == DiskSnapshotSource.Snapshot ? string.Empty : DiskSnapshotReasons.NoSnapshots), nested);

    private static string? TagOf(IReadOnlyList<string> arguments) => arguments.Select((argument, index) => (argument, index)).Where(pair => pair.argument == "--tag").Select(pair => arguments[pair.index + 1]).SingleOrDefault();

    private static string ExcludeFileOf(IReadOnlyList<string> arguments) => arguments[arguments.Select((argument, index) => (argument, index)).Single(pair => pair.argument == "--exclude-file").index + 1];

    // restic expands $$ and ${NAME} on each line of an exclude file
    private static List<string> ExcludesIn(IReadOnlyList<string> arguments, IReadOnlyDictionary<string, string> environment) =>
        File.ReadLines(ExcludeFileOf(arguments))
            .Select(line => string.Join('$', line.Split("$$").Select(part => environment.Aggregate(part, (text, variable) => text.Replace("${" + variable.Key + "}", variable.Value, StringComparison.Ordinal)))))
            .ToList();

    // restic applies --exclude arguments before the lines of an exclude file
    private static List<string> ExcludesRead(IReadOnlyList<string> arguments, IReadOnlyDictionary<string, string> environment) =>
        [.. ExcludesOf(arguments), .. arguments.Contains("--exclude-file") ? ExcludesIn(arguments, environment) : []];

    // restic reads an exclude file with a bufio.Scanner, which stops at a line longer than its 64 KiB buffer
    private static bool HasExcludeLineTooLongForRestic(IReadOnlyList<string> arguments) =>
        arguments.Contains("--exclude-file") && File.ReadLines(ExcludeFileOf(arguments)).Any(line => Encoding.UTF8.GetByteCount(line) + System.Environment.NewLine.Length > 64 * 1024);

    private static DiskSnapshotUnit FeedsMount(string path) =>
        new(path + string.Concat(Enumerable.Repeat("/" + new string('\n', 250), 16)), "fuse.sshfs", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse);

    [Fact]
    public async Task TheExcludeFileIsClosedBeforeResticReadsIt()
    {
        using var excludeFile = await DiskSnapshotRestic.WriteExcludeFileAsync(["*.tmp"], directory, TestContext.Current.CancellationToken);

        await using var exclusive = new FileStream(excludeFile.Name, FileMode.Open, FileAccess.Read, FileShare.None);

        Assert.NotEqual(0, exclusive.Length);
    }

    [Fact]
    public async Task FoldersThatAreAllSnapshottedAreBackedUpThroughTheHelperAndTaggedAsSuch()
    {
        var fixture = Fixture();
        var activities = new List<EngineActivity>();

        var record = await fixture.Engine.BackupAsync(Config, activities.Add, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Equal(record.FinishedAt, record.DiskSnapshotsWorked?.At);
        Assert.Equal("backup", request.Arguments[0]);
        Assert.Equal(BackupReadMode.Snapshots, record.ReadMode);
        Assert.Equal(DiskSnapshotTags.Full, TagOf(request.Arguments));
        Assert.Equal([Documents, Photos], request.Folders);
        Assert.Equal([Cache, Cache + "-tmp"], request.Writable);
        Assert.Equal(DiskSnapshotCapacity.Writable, request.Writable.Count);
        Assert.All(request.Writable, writable => Assert.True(Directory.Exists(writable)));
        Assert.Equal(Cache + "-tmp", request.Environment["TMPDIR"]);
        Assert.Equal("Signature: 8a477f597d28d172789f06886806bc55", File.ReadLines(Path.Combine(request.Environment["TMPDIR"], "CACHEDIR.TAG")).First());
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
    public async Task PendingCleanupAddsAWarningOnlyToTheRunThatReportsIt()
    {
        var fixture = Fixture();
        var cancellation = TestContext.Current.CancellationToken;
        snapshots.CleanupPending = true;

        var first = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation);
        snapshots.CleanupPending = false;
        var next = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation);

        var firstEntry = RunEntry.FromBackup(first, null, null);
        var nextEntry = RunEntry.FromBackup(next, null, null);
        Assert.Equal(BackupStatus.Complete, first.Status);
        Assert.Equal(BackupStatus.Complete, firstEntry.Result);
        Assert.Equal(Text.DiskSnapshotCleanupPending, firstEntry.Note);
        Assert.Equal(BackupStatus.Complete, nextEntry.Result);
        Assert.Null(nextEntry.Note);
    }

    [Fact]
    public async Task SomeFoldersReadLiveMakeThePartialTag()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot), Probe(Photos, DiskSnapshotSource.Live)];
        snapshots.Outcome = folder => folder == Documents ? DiskSnapshotSource.Snapshot : DiskSnapshotSource.Live;

        var config = Config with { DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [Documents]) };
        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(BackupReadMode.Mixed, RunEntry.FromBackup(record, null, null).ReadMode);
        Assert.Equal([Documents], record.DiskSnapshotsWorked?.Units);
        Assert.Equal(record.FinishedAt, record.DiskSnapshotsWorked?.At);
        Assert.Null(record.Message);
        Assert.Null(record.DiskSnapshotFallback);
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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WithNoFolderOnASnapshotFilesystemResticRunsDirectlyWithoutATag(bool workedBefore)
    {
        var fixture = Fixture();
        const string detail = "xfs has no disk snapshots";
        snapshots.Probe = folders => folders.Select(folder => new DiskSnapshotProbe(new(folder, "xfs", DiskSnapshotSource.Live, DiskSnapshotReasons.NoSnapshots, detail), [])).ToList();
        var config = Config with { DiskSnapshotsWorked = workedBefore ? Worked : null };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(BackupReadMode.Live, record.ReadMode);
        Assert.Equal(Text.DiskSnapshotsUnavailable + " " + detail, record.DiskSnapshotFallback?.Reason);
        Assert.Null(record.Message);
        Assert.Null(record.DiskSnapshotsWorked);
        Assert.Empty(snapshots.Requests);
        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        Assert.Null(TagOf(backup.Arguments));
        Assert.Equal("device-id-for-hardlinks", backup.Environment["RESTIC_FEATURES"]);
    }

    [Fact]
    public async Task TheBackupDropsAUnitOnAnUnsupportedFilesystemEvenWhenTheProbePredictedASnapshot()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        snapshots.Reason = folder => folder == Photos ? DiskSnapshotReasons.NoSnapshots : string.Empty;
        snapshots.Detail = folder => folder == Photos ? "xfs has no disk snapshots" : string.Empty;
        var config = Config with { DiskSnapshotsWorked = Worked, WriteOnce = true };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
        Assert.Equal(record.FinishedAt, record.DiskSnapshotsWorked?.At);
        Assert.Equal([Documents], record.DiskSnapshotsWorked?.Units);
    }

    [Fact]
    public async Task ABackupKeepsPreviouslySnapshottedUnitsInScopeAndAddsNewOnes()
    {
        var fixture = Fixture();
        var pool = new DiskSnapshotUnit(Documents + "/pool", "btrfs", DiskSnapshotSource.Snapshot);
        var excluded = pool with { Path = Documents + "/excluded" };
        snapshots.Nested = [pool, excluded];
        var model = await SnapshotModelAsync(fixture, [Documents, Photos], []);

        await BackUpAsync(model);
        var first = Assert.IsType<RunRecord>(model.Config.LastRun);
        Assert.Equal(first.FinishedAt, model.Config.DiskSnapshotsWorked?.At);
        Assert.Equal([Documents, excluded.Path, pool.Path, Photos], model.Config.DiskSnapshotsWorked?.Units);

        const string music = "/home/test/Music";
        model.UpdateConfig(config => config with { Folders = [music, Documents], Excludes = [excluded.Path] });
        model.AcknowledgeDiskSnapshotsNotice(first.FinishedAt);
        snapshots.Probe = _ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "no helper");

        var loss = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, Documents + " · " + pool.Path);
        var warning = loss + " · " + Text.DiskSnapshotHelperMissing;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            await BackUpAsync(model);
            Assert.Equal(BackupStatus.Warn, model.Config.LastRun?.Status);
            Assert.Equal(warning, model.Config.LastRun?.Message);
            Assert.Equal(warning, model.Config.Runs?[0].Note);
            Assert.Equal(Text.DiskSnapshotHelperMissing, model.Config.LastRun?.DiskSnapshotFallback?.Reason);
            Assert.Equal(first.FinishedAt, model.Config.DiskSnapshotsWorked?.At);
            Assert.Equal([Documents, pool.Path], model.Config.DiskSnapshotsWorked?.Units);
        }

        snapshots.Probe = _ => [Probe(music, DiskSnapshotSource.Snapshot), Probe(Documents, DiskSnapshotSource.Snapshot, pool)];
        snapshots.Nested = [pool with { Source = DiskSnapshotSource.Live, Reason = "pool-full", Detail = "thin pool is full" }];
        await BackUpAsync(model);

        Assert.Equal(BackupStatus.Warn, model.Config.LastRun?.Status);
        Assert.Equal(model.Config.LastRun?.FinishedAt, model.Config.DiskSnapshotsWorked?.At);
        Assert.Equal([Documents, pool.Path, music], model.Config.DiskSnapshotsWorked?.Units);
    }

    [Fact]
    public async Task AnInspectionErrorKeepsUnreportedNestedSnapshotHistory()
    {
        var fixture = Fixture();
        const string pool = Documents + "/pool";
        const string detail = "failed to inspect btrfs subvolumes";
        snapshots.Probe = _ => [new(new(Documents, "btrfs", DiskSnapshotSource.Live, DiskSnapshotReasons.Error, detail), [])];
        var worked = new DiskSnapshotsWorked(DateTimeOffset.UnixEpoch, [Documents, pool]);
        var config = Config with { Folders = [Documents], DiskSnapshotsWorked = worked };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(worked.At, record.DiskSnapshotsWorked?.At);
        Assert.Equal(worked.Units, record.DiskSnapshotsWorked?.Units);
        var poolWarning = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, pool, detail);
        Assert.Contains(poolWarning, record.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TooManyNestedFilesystemsWarnsForAnUnreportedSnapshotUnit()
    {
        var fixture = Fixture();
        const string pool = Documents + "/pool";
        const string detail = "too many nested filesystems";
        snapshots.Probe = _ => [new(new(Documents, "btrfs", DiskSnapshotSource.Live, DiskSnapshotReasons.Error, detail), []), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Outcome = folder => folder == Documents ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        snapshots.Reason = folder => folder == Documents ? DiskSnapshotReasons.Error : string.Empty;
        snapshots.Detail = folder => folder == Documents ? detail : string.Empty;
        var config = Config with { DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [pool, Photos]) };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal([pool, Photos], record.DiskSnapshotsWorked?.Units);
        var poolWarning = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, pool, detail);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, poolWarning), record.Message);
    }

    [Theory]
    [InlineData(DiskSnapshotReasons.Error, BackupStatus.Warn)]
    [InlineData(DiskSnapshotReasons.NoSnapshots, BackupStatus.Complete)]
    [InlineData("pool-full", BackupStatus.Complete)]
    public async Task OnlyTheClosestReportedAncestorCanConfirmThatANestedUnitIsGone(string reason, BackupStatus expected)
    {
        var fixture = Fixture();
        const string mount = Documents + "/mount";
        const string pool = mount + "/pool";
        const string detail = "mount detail";
        snapshots.Nested = [new(mount, "btrfs", DiskSnapshotSource.Live, reason, detail)];
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, [.. snapshots.Nested]), Probe(Photos, DiskSnapshotSource.Snapshot)];
        var config = Config with { DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [pool]) };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(expected, record.Status);
        if (expected == BackupStatus.Warn)
        {
            Assert.Equal([Documents, pool, Photos], record.DiskSnapshotsWorked?.Units);
            var poolWarning = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, pool, detail);
            Assert.Contains(poolWarning, record.Message, StringComparison.Ordinal);
        }
        else
        {
            Assert.Equal([Documents, Photos], record.DiskSnapshotsWorked?.Units);
            Assert.Null(record.Message);
        }
    }

    [Fact]
    public async Task ARunThatNoLongerReportsAMountPrunesItsHistoryEvenIfTheProbeReportedAnErrorThere()
    {
        var fixture = Fixture();
        const string mount = Documents + "/mount";
        const string pool = mount + "/pool";
        var probeOnlyMount = new DiskSnapshotUnit(mount, "btrfs", DiskSnapshotSource.Live, DiskSnapshotReasons.Error, "failed to inspect mount");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, probeOnlyMount), Probe(Photos, DiskSnapshotSource.Snapshot)];
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(new ResticResult(0, invocation.Arguments[0] == "tag" ? Retagged : string.Empty, string.Empty));
        var config = Config with { DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [pool]) };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Single(snapshots.Requests);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
        Assert.Equal([Documents, Photos], record.DiskSnapshotsWorked?.Units);
    }

    [Theory]
    [InlineData(Documents, Documents + "/")]
    [InlineData("/", "//")]
    public async Task AFolderWithATrailingSeparatorMatchesItsSnapshotHistory(string path, string configuredPath)
    {
        var fixture = Fixture();
        const string detail = "thin pool is full";
        snapshots.Probe = _ => [new(new(configuredPath, "xfs", DiskSnapshotSource.Live, "pool-full", detail), []), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Outcome = folder => folder == configuredPath ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        snapshots.Reason = folder => folder == configuredPath ? "pool-full" : string.Empty;
        snapshots.Detail = folder => folder == configuredPath ? detail : string.Empty;
        var config = Config with { Folders = [configuredPath, Photos], DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [path, Photos]) };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal([path, Photos], record.DiskSnapshotsWorked?.Units);
        var warning = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, path, detail);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, warning), record.Message);
    }

    [Theory]
    [InlineData(Documents, Documents + "/")]
    [InlineData("/", "//")]
    public async Task ASuccessfulSnapshotReadWithATrailingSeparatorKeepsCanonicalHistory(string path, string configuredPath)
    {
        var fixture = Fixture();
        var config = Config with { Folders = [configuredPath, Photos], DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [path, Photos]) };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.Message);
        Assert.Equal([path, Photos], record.DiskSnapshotsWorked?.Units);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RenamingOrRemovingANestedSubvolumeForgetsItsOldPath(bool renamed)
    {
        var fixture = Fixture();
        var nested = new DiskSnapshotUnit(Documents + "/pool", "btrfs", DiskSnapshotSource.Snapshot);
        snapshots.Nested = [nested];
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, [.. snapshots.Nested]), Probe(Photos, DiskSnapshotSource.Snapshot)];
        using var model = await SnapshotModelAsync(fixture, [Documents, Photos], []);
        await BackUpAsync(model);
        Assert.Equal([Documents, nested.Path, Photos], model.Config.DiskSnapshotsWorked?.Units);

        var newPath = Documents + "/renamed";
        snapshots.Nested = renamed ? [nested with { Path = newPath }] : [];
        await BackUpAsync(model);

        Assert.Equal(BackupStatus.Complete, model.Config.LastRun?.Status);
        Assert.Null(model.Config.LastRun?.Message);
        Assert.Equal(renamed ? [Documents, newPath, Photos] : new[] { Documents, Photos }, model.Config.DiskSnapshotsWorked?.Units);
    }

    [Fact]
    public async Task ATaggedBackupDoesNotEstablishSnapshotHistoryOnUpgrade()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "no helper");
        var folders = Config.Folders;
        var previous = new Snapshot("abcdef", "abcdef", DateTimeOffset.UnixEpoch.AddDays(1), folders, Config.Host, [DiskSnapshotTags.Full], null, null, null);
        using var model = await SnapshotModelAsync(fixture, folders, [], [previous]);

        Assert.Equal(previous, Assert.Single(model.Snapshots));
        Assert.Null(model.Config.DiskSnapshotsWorked);
        Assert.Null(model.Config.DiskSnapshotsNoticeAcknowledgedAt);
        await BackUpAsync(model);

        Assert.Equal(BackupStatus.Complete, model.Config.LastRun?.Status);
        Assert.Null(model.Config.LastRun?.Message);
        Assert.Null(model.Config.DiskSnapshotsWorked);
    }

    private static async Task<AppModel> SnapshotModelAsync(EngineFixture fixture, IReadOnlyList<string> folders, IReadOnlyList<string> excludes, IReadOnlyList<Snapshot>? previous = null)
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        world.Platform.Home = "/home/test";
        var store = new ConfigStore(world.ConfigFile);
        var config = store.Load(Config.Host, world.Platform.Home, world.Platform.Desktop);
        store.Save(config with { Folders = folders, Excludes = excludes });
        world.Engine.SnapshotList = previous ?? [];
        world.Engine.Backup = cancellation => fixture.Engine.BackupAsync(world.Engine.BackedUp[^1], _ => { }, cancellation: cancellation);
        return await world.SignedInAsync();
    }

    private static async Task BackUpAsync(AppModel model)
    {
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Changed(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName == nameof(AppModel.CanBackUpNow) && model.CanBackUpNow)
            {
                finished.TrySetResult();
            }
        }

        model.PropertyChanged += Changed;
        try
        {
            model.BackUpNow();
            await finished.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        }
        finally
        {
            model.PropertyChanged -= Changed;
        }
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public async Task AnUnavailableHelperBacksUpDirectlyInTheSameAttemptAndSaysWhy(bool atProbe, bool workedBefore)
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

        var config = Config with { DiskSnapshotsWorked = workedBefore ? Worked : null };
        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(workedBefore ? BackupStatus.Warn : BackupStatus.Complete, record.Status);
        Assert.Equal(workedBefore ? Worked.Units : null, record.DiskSnapshotsWorked?.Units);
        Assert.Equal(workedBefore ? Worked.At : null, record.DiskSnapshotsWorked?.At);
        Assert.Null(record.Warnings);
        Assert.Equal(!atProbe, record.DiskSnapshotFallback?.AppliesTo(config));
        Assert.Equal("abc123", record.SnapshotId);
        Assert.Null(TagOf(fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup").Arguments));
        Assert.Equal("unsupported", fixture.Api.Logs.Single(log => log.Summary == "Failed to create disk snapshot").Data["error"]);
        var loss = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, Documents + " · " + Photos);
        Assert.Equal(workedBefore ? loss + " · " + Text.DiskSnapshotUnsupported : null, record.Message);
        var telemetryError = Assert.IsType<string>(fixture.Api.Logs.Single(log => log.Summary == "Backup finished").Data["error"]);
        if (workedBefore)
        {
            Assert.StartsWith(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, "<path:"), telemetryError, StringComparison.Ordinal);
            Assert.DoesNotContain(Documents, telemetryError, StringComparison.Ordinal);
        }
        else
        {
            Assert.Equal("disk snapshot: unsupported", telemetryError);
        }
        Assert.Equal(Text.DiskSnapshotUnsupported, record.DiskSnapshotFallback?.Reason);
        Assert.Contains("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task ReadingOnlyANestedUnitFromASnapshotCounts()
    {
        var fixture = Fixture();
        var nested = new DiskSnapshotUnit(Documents + "/pool", "btrfs", DiskSnapshotSource.Snapshot);
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Live, nested), Probe(Photos, DiskSnapshotSource.Live)];
        snapshots.Outcome = _ => DiskSnapshotSource.Live;
        snapshots.Nested = [nested];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(record.FinishedAt, record.DiskSnapshotsWorked?.At);
        Assert.Equal([nested.Path], record.DiskSnapshotsWorked?.Units);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Null(record.DiskSnapshotFallback);
    }

    public static TheoryData<string, string> ReadLiveReasons => new()
    {
        { DiskSnapshotFailures.HelperMissing, Text.DiskSnapshotHelperMissing },
        { DiskSnapshotFailures.HelperOutdated, Text.DiskSnapshotHelperOutdated },
        { DiskSnapshotFailures.Unsupported, Text.DiskSnapshotUnsupported },
        { DiskSnapshotFailures.NotAllowed, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, "polkit said no") },
        { DiskSnapshotFailures.CreateFailed, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, "polkit said no") },
    };

    [Theory]
    [MemberData(nameof(ReadLiveReasons))]
    public async Task ARunThatFellBackToReadingLiveSaysWhyAndStillPrunes(string code, string message)
    {
        var fixture = Fixture();
        snapshots.Backup = (_, _) => throw new DiskSnapshotsUnavailableException(code, "polkit said no");

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal((BackupStatus.Complete, message), (record.Status, record.DiskSnapshotFallback?.Reason));
        Assert.Null(record.Message);
        Assert.Contains("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task APruneFailureAfterALiveFallbackKeepsTheFallbackOutOfHistory()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "no helper");
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] == "forget" ? new ResticResult(1, string.Empty, "repository is locked") : new ResticResult(0, string.Empty, string.Empty));

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var pruneFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, ResticCommand.FailureMessage(new ResticResult(1, string.Empty, "repository is locked")));
        Assert.Equal((BackupStatus.Complete, pruneFailure), (record.Status, record.Message));
        Assert.Equal(BackupReadMode.HelperMissing, record.ReadMode);
        Assert.Equal(Text.DiskSnapshotHelperMissing, record.DiskSnapshotFallback?.Reason);
        var history = RunEntry.FromBackup(record, null, null);
        Assert.Equal(BackupStatus.Warn, history.Result);
        Assert.Null(history.Note);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task AFileWarningIncludesSnapshotRegressionsInHistory(bool workedBefore, bool unreadable)
    {
        var fixture = Fixture();
        const string detail = "thin pool is full";
        const string unreadFile = Documents + "/secret.txt";
        snapshots.Probe = folders => folders.Select(folder => new DiskSnapshotProbe(new(folder, "ext4", DiskSnapshotSource.Live, "pool-full", detail), [])).ToList();
        if (unreadable)
        {
            var stderr = $$"""{"message_type":"error","error":{"message":"permission denied"},"during":"archival","item":"{{unreadFile}}"}""";
            fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] == "backup"
                ? new ResticResult(ResticExitCode.CouldNotReadSource, string.Empty, stderr)
                : new ResticResult(0, string.Empty, string.Empty));
        }
        else
        {
            mounts.Units = [Rclone];
        }

        var config = Config with { DiskSnapshotsWorked = workedBefore ? Worked : null };
        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var fileWarning = unreadable ? Text.StatusCouldNotBackUpOneFile : string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedFuse, Rclone.Path);
        var reason = Text.DiskSnapshotsUnavailable + " " + detail;
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(unreadable ? unreadFile : Rclone.Path, Assert.Single(record.Warnings!.Items).Path);
        Assert.Equal(reason, record.DiskSnapshotFallback?.Reason);
        var units = string.Join(" · ", config.Folders.Select(path => string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, path, detail)));
        var loss = string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, units);
        Assert.Equal(workedBefore ? fileWarning + " · " + loss : fileWarning, record.Message);
        Assert.Equal(record.Message, RunEntry.FromBackup(record, null, null).Note);
    }

    [Fact]
    public async Task ACacheInsideAMountTheSnapshotWouldMaskIsReadLiveWithItsReason()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Only Linux runs the snapshot helper with native Linux paths.");
        var fixture = Fixture();
        var cacheMount = new DiskSnapshotUnit(directory, "tmpfs", DiskSnapshotSource.Skipped, "no-snapshots");
        snapshots.Probe = folders => [Probe(folders[0], DiskSnapshotSource.Snapshot, cacheMount), Probe(folders[1], DiskSnapshotSource.Snapshot)];

        var record = await fixture.Engine.BackupAsync(Config with { Excludes = [directory] }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Empty(snapshots.Requests);
        Assert.Contains("backup", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotWritableSkipped, Cache)), record.DiskSnapshotFallback?.Reason);
        Assert.Equal(DiskSnapshotFailures.WritableSkipped, fixture.Api.Logs.Single(log => log.Summary == "Failed to create disk snapshot").Data["error"]);
    }

    [Fact]
    public async Task ARuleThatIncludesAgainBesideAChosenFolderInsideASkippedMountCannotReopenIt()
    {
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var photos = nas.Path + "/photos";
        mounts.Units = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, photos], Excludes = ["!" + nas.Path + "/videos", photos + "/private"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.True(Exclusions.IsExcluded(nas.Path + "/videos/film.mkv", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(photos + "/private/diary.txt", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(photos + "/holiday.jpg", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
    }

    [Theory]
    [InlineData("*.jpg", "!keep.jpg", "keep.jpg", "x.jpg")]
    [InlineData("*.txt", "!keep.txt", "keep.txt", "a.txt")]
    public async Task AnExceptionToARuleKeepsApplyingInsideAndBesideAChosenFolderOnASkippedMount(string rule, string exception, string kept, string dropped)
    {
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var photos = nas.Path + "/photos";
        mounts.Units = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, photos], Excludes = [rule, exception] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.False(Exclusions.IsExcluded(photos + "/" + kept, excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/" + kept, excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(photos + "/" + dropped, excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(Documents + "/" + dropped, excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/" + kept, excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/videos/" + kept, excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/photosX/a", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/p", excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task AnExceptionToARootedRuleKeepsApplyingBesideAChosenFolderOnASkippedMount()
    {
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        mounts.Units = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, nas.Path + "/photos"], Excludes = [Documents + "/*", "!" + Documents + "/keep"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.False(Exclusions.IsExcluded(Documents + "/keep/f", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(Documents + "/other", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task ChosenFoldersAtDifferentDepthsOnASkippedMountKeepTheirOddNamesAndNothingBesideThem()
    {
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var odd = nas.Path + "/a-]b";
        var deep = nas.Path + "/docs/w[\U0001F600]rk";
        mounts.Units = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, odd, deep] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.All(excludes, pattern => Assert.NotNull(ExcludePattern.Parse(pattern, PathStyle.Unix)));
        Assert.False(Exclusions.IsExcluded(odd + "/file", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(deep + "/file", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(nas.Path + "/docs", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        string[] beside =
        [
            "a", "a-", "a-]", "a-]bc", "a_]b", "a-]c", "b", "-", "]", "[", "docs/w", "docs/w[", "docs/w[\U0001F601]rk", "docs/w[\U0001F600]rkX", "docs/other", "docs/x/y", "\U0001F600",
        ];
        Assert.All(beside, name => Assert.True(Exclusions.IsExcluded(nas.Path + "/" + name, excludes, PathStyle.Unix), name));
    }

    [Fact]
    public async Task ChosenFoldersOnASkippedMountWhoseNamesStartWithDotsKeepTheirFilesAndTheMountsParent()
    {
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var hidden = nas.Path + "/.photos";
        var dotted = nas.Path + "/..archive";
        mounts.Units = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, hidden, dotted] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.DoesNotContain(excludes, pattern => pattern.EndsWith("/.", StringComparison.Ordinal) || pattern.EndsWith("/..", StringComparison.Ordinal));
        Assert.False(Exclusions.IsExcluded(hidden + "/f", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(dotted + "/f", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(nas.Path, excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.All(["other", ".x", "..x", ".photosX", "..archiveX", "..."], name => Assert.True(Exclusions.IsExcluded(nas.Path + "/" + name, excludes, PathStyle.Unix), name));
    }

    [Fact]
    public async Task LongChosenNamesOnASkippedMountExcludeAllSiblings()
    {
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var spelled = new string('l', 32);
        var deep = "/" + new string('a', 250) + "/" + new string('b', 250);
        mounts.Units = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, nas.Path + "/" + spelled + "-chosen", nas.Path + deep] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.InRange(excludes.Sum(Encoding.UTF8.GetByteCount), 0, (1 << 20) / 2);
        Assert.False(Exclusions.IsExcluded(nas.Path + "/" + spelled + "-chosen/f", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(nas.Path + deep + "/f", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/" + spelled[..^1] + "x", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/" + spelled + "-sibling/file", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/" + spelled + "-chosen-extra/file", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + deep + "x/file", excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task FiveLongChosenNamesOnASkippedMountFitInTheSnapshotHelperArguments()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var chosen = "abcde".Select(initial => nas.Path + "/" + new string(initial, 250)).ToList();
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), .. chosen.Select(folder => Probe(folder, DiskSnapshotSource.Live))];
        snapshots.Outcome = folder => folder == Documents ? DiskSnapshotSource.Snapshot : DiskSnapshotSource.Live;
        snapshots.Nested = [nas];

        await fixture.Engine.BackupAsync(Config with { Folders = [Documents, .. chosen] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        var excludes = Assert.Single(snapshots.Excludes);
        Assert.DoesNotContain("--exclude", request.Arguments);
        Assert.False(File.Exists(ExcludeFileOf(request.Arguments)));
        Assert.All(chosen, folder => Assert.False(Exclusions.IsExcluded(folder + "/f", excludes, PathStyle.Unix)));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
        Assert.Equal([Documents, .. chosen], request.Folders);
        Assert.Equal(DiskSnapshotTags.Partial, TagOf(request.Arguments));
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ADirectRunKeepingADeepFolderOnASkippedMountReadsItsExcludesFromAFile(bool helperFailsDuringBackup)
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var deep = nas.Path + string.Concat(Enumerable.Range(0, 10).Select(index => "/" + new string((char)('a' + index), 250)));
        mounts.Units = [nas];
        if (helperFailsDuringBackup)
        {
            snapshots.Backup = (_, _) => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, "no space left");
        }

        var record = await fixture.Engine.BackupAsync(Config with { Folders = [Documents, deep], UsesDiskSnapshots = helperFailsDuringBackup }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        var excludes = Assert.Single(backupExcludes);
        Assert.Equal(helperFailsDuringBackup ? 1 : 0, snapshots.Requests.Count);
        Assert.DoesNotContain("--exclude", backup.Arguments);
        Assert.InRange(backup.Arguments.Sum(Encoding.UTF8.GetByteCount), 0, 64 * 1024);
        Assert.False(File.Exists(ExcludeFileOf(backup.Arguments)));
        Assert.False(Exclusions.IsExcluded(deep + "/f", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(deep[..^1] + "x/f", excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ADirectRunWhoseExcludesFitInArgumentsLeavesOutTheMountsWithoutATemporaryFolder(bool withSnapshots)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || System.Environment.IsPrivilegedProcess, "needs a folder this user cannot write to");
        if (OperatingSystem.IsWindows()) return;
        var fixture = Fixture(withSnapshots: withSnapshots);
        mounts.Units = [Rclone];
        Directory.CreateDirectory(Cache);
        File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

            var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
            Assert.Empty(snapshots.Requests);
            Assert.DoesNotContain("--exclude-file", backup.Arguments);
            Assert.True(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", ExcludesOf(backup.Arguments), PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", ExcludesOf(backup.Arguments), PathStyle.Unix));
            Assert.Equal(BackupStatus.Warn, record.Status);
        }
        finally
        {
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    public async Task ADirectRunWithMoreExcludesThanArgumentsHoldFailsWhenItCannotWriteThemToAFile()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || System.Environment.IsPrivilegedProcess, "needs a folder this user cannot write to");
        if (OperatingSystem.IsWindows()) return;
        var fixture = Fixture(withSnapshots: false);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        mounts.Units = [nas];
        Directory.CreateDirectory(Cache);
        File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            var record = await fixture.Engine.BackupAsync(Config with { Folders = [Documents, nas.Path + "/" + new string('a', 250) + "/" + new string('b', 250)] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

            Assert.Equal(BackupStatus.Failed, record.Status);
            Assert.StartsWith(string.Format(CultureInfo.CurrentCulture, Text.ErrorLocalAccessDenied, string.Empty), record.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("backup", fixture.Restic.Commands);
        }
        finally
        {
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AMountPathTooLongForAnExcludeFileLineIsLeftOutThroughArguments(bool keepsALongFolderOnAnotherMount)
    {
        var fixture = Fixture(withSnapshots: false);
        var feeds = new DiskSnapshotUnit(Documents + string.Concat(Enumerable.Repeat("/" + new string('\n', 250), 12)), "fuse.sshfs", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse);
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        var chosen = nas.Path + "/" + new string('a', 250) + "/" + new string('b', 250);
        mounts.Units = [feeds, nas];

        var record = await fixture.Engine.BackupAsync(Config with { Folders = keepsALongFolderOnAnotherMount ? [Documents, chosen] : [Documents] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        var excludes = Assert.Single(backupExcludes);
        Assert.Equal(keepsALongFolderOnAnotherMount, backup.Arguments.Contains("--exclude-file"));
        Assert.InRange(backup.Arguments.Sum(Encoding.UTF8.GetByteCount), 0, 64 * 1024);
        Assert.True(Exclusions.IsExcluded(feeds.Path + "/f", ExcludesOf(backup.Arguments), PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
        Assert.Equal(keepsALongFolderOnAnotherMount, !Exclusions.IsExcluded(chosen + "/f", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
    }

    [Fact]
    public async Task ASnapshotRunWithAMountPathTooLongForAnExcludeFileLineLeavesItOutThroughArguments()
    {
        var fixture = Fixture();
        var feeds = FeedsMount(Documents + "/feeds");
        mounts.Units = [feeds];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        var excludes = Assert.Single(snapshots.Excludes);
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Contains("--exclude-file", request.Arguments);
        Assert.True(Exclusions.IsExcluded(feeds.Path + "/f", ExcludesOf(request.Arguments), PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.DoesNotContain("backup", fixture.Restic.Commands);
    }

    [Fact]
    public async Task ANegatedExcludeDoesNotTakeBackAMountPathLeftOutThroughArguments()
    {
        var fixture = Fixture();
        var feeds = FeedsMount(Documents + "/feeds");
        mounts.Units = [feeds];

        var record = await fixture.Engine.BackupAsync(Config with { Excludes = ["**/*.iso", "!**/keep.iso"] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(snapshots.Excludes);
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.True(Exclusions.IsExcluded(feeds.Path + "/keep.iso", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/keep.iso", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(Documents + "/other.iso", excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task MountPathsTooLongForAnExcludeFileAndForArgumentsAreReadLiveWithTheReason()
    {
        var fixture = Fixture();
        var feeds = Enumerable.Range(0, 20).Select(index => FeedsMount(Documents + "/feeds" + index)).ToList();
        mounts.Units = feeds;

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        var excludes = Assert.Single(backupExcludes);
        Assert.Empty(snapshots.Requests);
        Assert.All(feeds, unit => Assert.True(Exclusions.IsExcluded(unit.Path + "/f", excludes, PathStyle.Unix)));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusFoldersNotBackedUp, feeds.Count), record.Message);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, Text.DiskSnapshotExcludesTooLong), record.DiskSnapshotFallback?.Reason);
        Assert.Equal(DiskSnapshotFailures.ExcludesTooLong, fixture.Api.Logs.Single(log => log.Summary == "Failed to create disk snapshot").Data["error"]);
    }

    [Fact]
    public async Task MoreFoldersThanASnapshotBackupTakesAreReadLiveWithTheReason()
    {
        var fixture = Fixture();
        var folders = Enumerable.Range(0, 13).Select(index => $"/home/test/Folder{index}").ToList();

        var record = await fixture.Engine.BackupAsync(Config with { Folders = folders }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(1, snapshots.Probes);
        Assert.Empty(snapshots.Requests);
        Assert.Contains("backup", fixture.Restic.Commands);
        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTooManyFolders, 12), record.DiskSnapshotFallback?.Reason);
        Assert.Equal(DiskSnapshotFailures.TooManyFolders, fixture.Api.Logs.Single(log => log.Summary == "Failed to create disk snapshot").Data["error"]);
    }

    [Fact]
    public async Task AsManyFoldersAsASnapshotBackupTakesAreBackedUpFromSnapshots()
    {
        var fixture = Fixture();
        var folders = Enumerable.Range(0, 12).Select(index => $"/home/test/Folder{index}").ToList();

        await fixture.Engine.BackupAsync(Config with { Folders = folders }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(folders, Assert.Single(snapshots.Requests).Folders);
    }

    [Fact]
    public async Task ASnapshotTemporaryFolderThatCannotBeMadeReadsLiveWithItsReason()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || System.Environment.IsPrivilegedProcess, "needs a folder this user cannot write to");
        if (OperatingSystem.IsWindows()) return;
        var fixture = Fixture();
        Directory.CreateDirectory(Cache);
        File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

            Assert.Empty(snapshots.Requests);
            Assert.Contains("backup", fixture.Restic.Commands);
            Assert.Equal(BackupStatus.Complete, record.Status);
            Assert.StartsWith(string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, string.Empty), record.DiskSnapshotFallback?.Reason, StringComparison.Ordinal);
        }
        finally
        {
            File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    public async Task WithoutAHelperTheMountsFoundOnThisComputerAreExcludedAndListed()
    {
        var fixture = Fixture(withSnapshots: false);
        mounts.Units = [Rclone];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.True(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", Assert.Single(backupExcludes), PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(new BackupWarning(Rclone.Path, Text.WarningSkippedFuse), Assert.Single(record.Warnings!.Items));
        Assert.Equal(1, record.Warnings.SkippedFolders);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkippedFuse, Rclone.Path), record.Message);
        Assert.Equal([Documents, Photos], Assert.Single(mounts.Asked));
    }

    [Fact]
    public async Task AProbedPlanAlsoSkipsTheMountsThisComputerShowsAndListsEachOnce()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        snapshots.Probe = folders => [Probe(folders[0], DiskSnapshotSource.Live, nas), Probe(folders[1], DiskSnapshotSource.Live)];
        mounts.Units = [nas, Rclone];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.True(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/film.mkv", excludes, PathStyle.Unix));
        Assert.Equal([nas.Path, Rclone.Path], record.Warnings!.Items.Select(item => item.Path));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task AHelperThatRefusesTheBackupFailsItWithItsReason(bool busy, bool workedBefore)
    {
        var fixture = Fixture();
        snapshots.Backup = (_, _) => throw new DiskSnapshotBackupRefusedException("polkit said no", busy);

        var config = Config with { DiskSnapshotsWorked = workedBefore ? Worked : null };
        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Failed, record.Status);
        var reason = busy ? Text.DiskSnapshotBusy : string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, "polkit said no");
        if (workedBefore)
        {
            Assert.StartsWith(reason, record.Message, StringComparison.Ordinal);
            Assert.Contains(Documents, record.Message, StringComparison.Ordinal);
            Assert.Contains(Photos, record.Message, StringComparison.Ordinal);
            Assert.Contains("polkit said no", record.Message, StringComparison.Ordinal);
        }
        else
        {
            Assert.Equal(reason, record.Message);
        }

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
    public async Task NetworkMountsTheHelperSkipsAreExcludedAndPreventPruning()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nas), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [nas];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var request = Assert.Single(snapshots.Requests);
        Assert.Equal(DiskSnapshotTags.Full, TagOf(request.Arguments));
        Assert.Contains(nas.Path, Assert.Single(snapshots.Excludes));
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal(new BackupWarning(nas.Path, Text.WarningSkippedNetwork), warning);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotSkipped, nas.Path), record.Message);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    public static TheoryData<string, string, string, string, string> LocalUnitsTheHelperSkips => new()
    {
        { "drive", "fuse.rclone", DiskSnapshotReasons.Fuse, nameof(Text.FolderSnapshotSkippedFuse), nameof(Text.WarningSkippedFuse) },
        { "windows", "fuseblk", DiskSnapshotReasons.Fuse, nameof(Text.FolderSnapshotSkippedFuse), nameof(Text.WarningSkippedFuse) },
        { "cache", "tmpfs", "no-snapshots", nameof(Text.FolderSnapshotSkippedUnread), nameof(Text.WarningSkippedUnread) },
        { "games", "ext4", "error", nameof(Text.FolderSnapshotSkippedUnread), nameof(Text.WarningSkippedUnread) },
    };

    [Theory]
    [MemberData(nameof(LocalUnitsTheHelperSkips))]
    public async Task ASkippedUnitThatIsNotOnTheNetworkIsNotCalledANetworkFolder(string name, string filesystem, string reason, string key, string warningKey)
    {
        var fixture = Fixture();
        var unit = new DiskSnapshotUnit(Documents + "/" + name, filesystem, DiskSnapshotSource.Skipped, reason);
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, unit), Probe(Photos, DiskSnapshotSource.Snapshot)];
        snapshots.Nested = [unit];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Contains(unit.Path, Assert.Single(snapshots.Excludes));
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal(new BackupWarning(unit.Path, Text.ResourceManager.GetString(warningKey, CultureInfo.CurrentCulture)!), warning);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ResourceManager.GetString(key, CultureInfo.CurrentCulture)!, unit.Path), record.Message);
        Assert.NotEqual(Text.WarningSkippedNetwork, warning.Reason);
        Assert.Equal(reason == DiskSnapshotReasons.Fuse ? 1 : 0, record.Warnings.SkippedFolders);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    public static TheoryData<string, string, string, string, string> LocalMountsInsideRemoteMounts => new()
    {
        { "nas", "nfs4", DiskSnapshotReasons.Network, nameof(Text.FolderSnapshotSkipped), "network" },
        { "drive", "fuse.mergerfs", DiskSnapshotReasons.Fuse, nameof(Text.FolderSnapshotSkippedFuse), "FUSE" },
    };

    private static DiskSnapshotUnit LocalMountInside(DiskSnapshotUnit remote) => new(remote.Path + "/disk", "ext4", DiskSnapshotSource.Skipped, remote.Reason);

    private static string SkippedMessage(string key, string path) => string.Format(CultureInfo.CurrentCulture, Text.ResourceManager.GetString(key, CultureInfo.CurrentCulture)!, path);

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

        var excludes = Assert.Single(snapshots.Excludes);
        Assert.Equal([remote.Path], excludes);
        Assert.True(Exclusions.IsExcluded(local.Path, excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal([remote.Path, local.Path], record.Warnings!.Items.Select(warning => warning.Path).ToList());
        var warning = Assert.Single(record.Warnings.Items, warning => warning.Path == local.Path);
        Assert.Equal(2, record.Warnings.SkippedFolders);
        Assert.Equal("Not backed up: this is a " + kind + " folder or is inside one.", warning.Reason);
        Assert.Equal(SkippedMessage(key, local.Path), DiskSnapshotReasons.SkippedMessage(local));
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusFoldersNotBackedUp, 2), record.Message);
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

        var excludes = Assert.Single(snapshots.Excludes);
        Assert.Contains(local.Path, excludes);
        Assert.DoesNotContain(remote.Path, excludes);
        Assert.Equal(BackupStatus.Warn, record.Status);
        var warning = Assert.Single(record.Warnings!.Items);
        Assert.Equal("Not backed up: this is a " + kind + " folder or is inside one.", warning.Reason);
        Assert.Equal(SkippedMessage(key, local.Path), record.Message);
        Assert.Equal("Not backed up: " + local.Path + " is a " + kind + " folder or is inside one.", record.Message);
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
        Assert.Equal(new BackupWarning(usb.Path, Text.WarningSkippedUnread), Assert.Single(record.Warnings!.Items));
    }

    [Fact]
    public async Task AFolderSkippedWithoutAReasonGetsTheGenericText()
    {
        var fixture = Fixture();
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Skipped : DiskSnapshotSource.Snapshot;

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(new BackupWarning(Photos, Text.WarningSkippedUnread), Assert.Single(record.Warnings!.Items));
        Assert.Equal(0, record.Warnings.SkippedFolders);
        Assert.Equal(Text.OverviewWarningsIntro, record.Warnings.Intro);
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

        var excludes = Assert.Single(snapshots.Excludes);
        Assert.DoesNotContain(excludes, pattern => pattern.StartsWith('!'));
        Assert.False(Exclusions.IsExcluded(nas.Path, excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(photos.Path, excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(photos.Path + "/holiday.jpg", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/other", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/p", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/photo", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/photosX/a", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/film.mkv", excludes, PathStyle.Unix));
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

        Assert.Contains(nas.Path, Assert.Single(backupExcludes));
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
    public async Task LaterBackupsThatSkipAMountDoNotPruneEarlierBackupsThatIncludedIt()
    {
        var fixture = Fixture();
        var config = Config with { UsesDiskSnapshots = false, Retention = RetentionPreset.LatestTwo.Retention() };
        var cancellation = TestContext.Current.CancellationToken;
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup") onLine!(Summary);
            return Task.FromResult(new ResticResult(0, string.Empty, string.Empty));
        };

        var before = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: cancellation);
        Assert.Equal(BackupStatus.Complete, before.Status);
        Assert.NotNull(before.SnapshotId);
        Assert.False(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", Assert.Single(backupExcludes), PathStyle.Unix));
        backupExcludes.Clear();
        fixture.Restic.Invocations.Clear();

        mounts.Units = [Rclone];
        for (var run = 0; run < 2; run++)
        {
            var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: cancellation);
            Assert.Equal(BackupStatus.Warn, record.Status);
            Assert.Equal(Rclone.Path, Assert.Single(record.Warnings!.Items).Path);
        }

        Assert.All(backupExcludes, excludes => Assert.True(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", excludes, PathStyle.Unix)));
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Fact]
    public async Task TurningDiskSnapshotsOffBacksUpDirectlyWithoutAskingTheHelper()
    {
        var fixture = Fixture();
        mounts.Units = [Rclone];

        var record = await fixture.Engine.BackupAsync(Config with { UsesDiskSnapshots = false }, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(0, snapshots.Probes);
        Assert.Empty(snapshots.Requests);
        Assert.True(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", Assert.Single(backupExcludes), PathStyle.Unix));
        Assert.Equal(Rclone.Path, Assert.Single(record.Warnings!.Items).Path);
        Assert.DoesNotContain(fixture.Api.Logs, log => log.Summary == "Failed to create disk snapshot");
    }

    [Fact]
    public async Task AHelperUnavailableAtTheProbeStillExcludesAndListsTheMountsFoundOnThisComputer()
    {
        var fixture = Fixture();
        snapshots.Probe = _ => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "no helper");
        mounts.Units = [Rclone];

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.True(Exclusions.IsExcluded(Rclone.Path + "/film.mkv", excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded(Documents + "/notes.txt", excludes, PathStyle.Unix));
        Assert.Equal(Rclone.Path, Assert.Single(record.Warnings!.Items).Path);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ABackupReadLiveAfterAllReadsTheMountsOnlyASnapshotWouldHideAndStillSkipsNetworkMounts(bool tooManyFolders)
    {
        var fixture = Fixture();
        var scratch = new DiskSnapshotUnit(Documents + "/scratch", "tmpfs", DiskSnapshotSource.Skipped, "no-snapshots");
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network);
        snapshots.Probe = folders => [.. folders.Select(folder => Probe(folder, DiskSnapshotSource.Snapshot, folder == Documents ? [scratch, nas] : []))];
        snapshots.Backup = (_, _) => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, "no space left");
        List<string> folders = tooManyFolders ? [Documents, .. Enumerable.Range(0, 12).Select(index => $"/home/test/Folder{index}")] : [Documents, Photos];

        var record = await fixture.Engine.BackupAsync(Config with { Folders = folders }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.Equal(tooManyFolders ? 0 : 1, snapshots.Requests.Count);
        Assert.False(Exclusions.IsExcluded(scratch.Path + "/notes.txt", excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(nas.Path + "/film.mkv", excludes, PathStyle.Unix));
        Assert.Equal(BackupStatus.Warn, record.Status);
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
        Assert.DoesNotContain("forget", fixture.Restic.Commands);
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
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.StatusItemsNotBackedUp, 2), record.Message);
    }

    [Fact]
    public async Task ASkippedMountIsExcludedEvenWhenAnEarlierPatternIncludedItAgain()
    {
        var fixture = Fixture();
        var nas = new DiskSnapshotUnit(Documents + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network");
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Live, nas), Probe(Photos, DiskSnapshotSource.Live)];

        var record = await fixture.Engine.BackupAsync(Config with { Excludes = [nas.Path, "!" + nas.Path] }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var excludes = Assert.Single(backupExcludes);
        Assert.True(Exclusions.IsExcluded(nas.Path, excludes, PathStyle.Unix));
        Assert.Equal(nas.Path, Assert.Single(record.Warnings!.Items).Path);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ABackupThatReadLessFromSnapshotsThanPredictedIsRetagged(bool workedBefore)
    {
        var fixture = Fixture();
        const string detail = "could not mount the snapshot";
        snapshots.Outcome = folder => folder == Photos ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        snapshots.Detail = folder => folder == Photos ? detail : string.Empty;
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(invocation.Arguments[0] == "tag"
            ? new ResticResult(0, """{"message_type":"changed","old_snapshot_id":"abc123","new_snapshot_id":"def456"}""" + "\n" + """{"message_type":"summary","changed_snapshots":1}""", string.Empty)
            : new ResticResult(0, string.Empty, string.Empty));

        var config = Config with { DiskSnapshotsWorked = workedBefore ? Worked : null };
        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);
        if (!workedBefore)
        {
            Assert.Equal([Documents], record.DiskSnapshotsWorked?.Units);
            var repeated = await fixture.Engine.BackupAsync(config with { DiskSnapshotsWorked = record.DiskSnapshotsWorked }, _ => { }, cancellation: TestContext.Current.CancellationToken);
            Assert.Equal(BackupStatus.Complete, repeated.Status);
            Assert.Null(repeated.Message);
            Assert.Equal([Documents], repeated.DiskSnapshotsWorked?.Units);
        }

        var retag = fixture.Restic.Invocations.First(invocation => invocation.Arguments[0] == "tag");
        Assert.Equal(["--remove", DiskSnapshotTags.Full, "--add", DiskSnapshotTags.Partial], retag.Arguments.SkipWhile(argument => argument != "--remove").Take(4));
        Assert.Equal("abc123", retag.Arguments[^1]);
        Assert.Equal(workedBefore ? BackupStatus.Warn : BackupStatus.Complete, record.Status);
        Assert.Equal("def456", record.SnapshotId);
        Assert.Equal(record.FinishedAt, record.DiskSnapshotsWorked?.At);
        Assert.Null(record.DiskSnapshotFallback);
        Assert.Equal(workedBefore
            ? string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, Photos, detail))
            : null, record.Message);
    }

    [Theory]
    [InlineData(false, DiskSnapshotSource.Live, true)]
    [InlineData(false, DiskSnapshotSource.Skipped, true)]
    [InlineData(true, DiskSnapshotSource.Skipped, true)]
    [InlineData(false, DiskSnapshotSource.Skipped, false)]
    public async Task LosingANestedSnapshotWarnsOnlyInScopeEvenWhenTheTagStaysTheSame(bool excluded, DiskSnapshotSource source, bool mixed)
    {
        var fixture = Fixture();
        var nested = new DiskSnapshotUnit(Documents + "/pool", "btrfs", DiskSnapshotSource.Snapshot);
        const string detail = "snapshot limit reached";
        var photos = mixed ? DiskSnapshotSource.Live : DiskSnapshotSource.Snapshot;
        snapshots.Probe = _ => [Probe(Documents, DiskSnapshotSource.Snapshot, nested), Probe(Photos, photos)];
        snapshots.Outcome = folder => folder == Photos ? photos : DiskSnapshotSource.Snapshot;
        snapshots.Nested = [nested with { Source = source, Detail = detail }];
        var config = Config with { Excludes = excluded ? [nested.Path] : [] };
        config = config with { DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, [Documents, nested.Path]) };

        var record = await fixture.Engine.BackupAsync(config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(excluded ? BackupStatus.Complete : BackupStatus.Warn, record.Status);
        Assert.Equal(mixed ? DiskSnapshotTags.Partial : DiskSnapshotTags.Full, TagOf(Assert.Single(snapshots.Requests).Arguments));
        Assert.DoesNotContain("tag", fixture.Restic.Commands);
        Assert.Equal(record.FinishedAt, record.DiskSnapshotsWorked?.At);
        Assert.Null(record.DiskSnapshotFallback);
        if (excluded)
        {
            Assert.Null(record.Message);
            Assert.DoesNotContain(nested.Path, record.DiskSnapshotsWorked!.Units);
        }
        else
        {
            Assert.Contains(nested.Path, record.DiskSnapshotsWorked!.Units);
            Assert.Contains(nested.Path, record.Message, StringComparison.Ordinal);
            Assert.Contains(detail, record.Message, StringComparison.Ordinal);
            Assert.DoesNotContain(Photos, record.Message, StringComparison.Ordinal);
        }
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
        Assert.Null(record.DiskSnapshotsWorked);
        Assert.Equal(Text.DiskSnapshotsUnavailable, record.DiskSnapshotFallback?.Reason);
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
        snapshots.Reason = folder => folder == nas.Path ? DiskSnapshotReasons.Network : string.Empty;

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

        var excludes = Assert.Single(snapshots.Excludes);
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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ACancelledHelperRunPreservesAnyCleanupWarning(bool cleanupPending)
    {
        var fixture = Fixture();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        snapshots.Backup = async (request, _) =>
        {
            await cancellation.CancelAsync();
            return new DiskSnapshotRun(130, [], []) { CleanupPending = cleanupPending };
        };

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: cancellation.Token);

        Assert.Equal(BackupStatus.Cancelled, record.Status);
        var warning = cleanupPending ? Text.DiskSnapshotCleanupPending : null;
        Assert.Equal(warning, record.SnapshotCleanupWarning);
        Assert.Equal(warning, RunEntry.FromBackup(record, null, null).Note);
    }

    [Fact]
    public async Task AHelperRunThatResticEndsOnAnOutsideSignalIsIncomplete()
    {
        var fixture = Fixture();
        snapshots.Backup = (request, _) => Task.FromResult(new DiskSnapshotRun(ResticExitCode.Interrupted, request.Folders.Select(folder => new DiskSnapshotUnit(folder, "btrfs", DiskSnapshotSource.Snapshot)).ToList(), []));

        var record = await fixture.Engine.BackupAsync(Config, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Incomplete, record.Status);
    }

    [Theory]
    [InlineData("0.20.0+futo.5", true)]
    [InlineData("0.19.1+futo.3+futo.520db2d", false)]
    [InlineData("0.18.1", false)]
    public async Task TheHelpersResticStopsGracefullyOnASignalButNeverOnItsStdin(string version, bool graceful)
    {
        var fixture = Fixture();
        fixture.Restic.Handler = (invocation, _, _) => Task.FromResult(new ResticResult(0, invocation.Arguments[0] == "version" ? $$"""{"message_type":"version","version":"{{version}}"}""" : string.Empty, string.Empty));
        using var kill = new CancellationTokenSource();

        await fixture.Engine.BackupAsync(Config, _ => { }, null, null, TestContext.Current.CancellationToken, kill.Token);

        var request = Assert.Single(snapshots.Requests);
        Assert.Equal(graceful, request.Arguments.Contains("--graceful-stop"));
        Assert.DoesNotContain("--stop-on-stdin-close", request.Arguments);
        Assert.Equal(kill.Token, request.Kill);
    }

    private sealed class ExcludeReadingRestic(IResticExecuting restic, List<IReadOnlyList<string>> excludes) : IResticExecuting
    {
        public Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default)
        {
            if (invocation.Arguments[0] == "backup")
            {
                excludes.Add(ExcludesRead(invocation.Arguments, invocation.Environment));
            }

            return restic.RunAsync(invocation, onLine, cancellation);
        }
    }

    private sealed class FakeSkippedMounts : ISkippedMounts
    {
        public IReadOnlyList<DiskSnapshotUnit> Units { get; set; } = [];

        public List<IReadOnlyList<string>> Asked { get; } = [];

        public Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
        {
            Asked.Add(folders);
            return Task.FromResult(Units);
        }
    }

    private sealed class FakeDiskSnapshots : IDiskSnapshotBackups
    {
        public int MostDirectories { get; set; } = 14;

        public int Probes { get; private set; }

        public List<DiskSnapshotRequest> Requests { get; } = [];

        public List<IReadOnlyList<string>> Excludes { get; } = [];

        public Func<IReadOnlyList<string>, IReadOnlyList<DiskSnapshotProbe>> Probe { get; set; } =
            folders => folders.Select(folder => DiskSnapshotBackupTests.Probe(folder, DiskSnapshotSource.Snapshot)).ToList();

        public Func<DiskSnapshotRequest, CancellationToken, Task<DiskSnapshotRun>>? Backup { get; set; }

        public int ExitCode { get; set; }

        public bool CleanupPending { get; set; }

        public IReadOnlyList<string> Stderr { get; set; } = [];

        public IReadOnlyList<DiskSnapshotUnit> Nested { get; set; } = [];

        public Func<string, DiskSnapshotSource> Outcome { get; set; } = _ => DiskSnapshotSource.Snapshot;

        public Func<string, string> Reason { get; set; } = _ => string.Empty;

        public Func<string, string> Detail { get; set; } = _ => string.Empty;

        public Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
        {
            Probes++;
            return Task.FromResult(Probe(folders));
        }

        public Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation)
        {
            Requests.Add(request);
            Excludes.Add(ExcludesRead(request.Arguments, request.Environment));
            if (HasExcludeLineTooLongForRestic(request.Arguments))
            {
                request.OnStderrLine("Fatal: bufio.Scanner: token too long");
                return Task.FromResult(new DiskSnapshotRun(1, request.Folders.Select(folder => new DiskSnapshotUnit(folder, "btrfs", DiskSnapshotSource.Snapshot)).ToList(), []));
            }

            if (Backup is { } backup) return backup(request, cancellation);
            request.OnStdoutLine("""{"message_type":"status","percent_done":0.5,"total_bytes":10,"bytes_done":5}""");
            request.OnStdoutLine(Summary);
            foreach (var line in Stderr)
            {
                request.OnStderrLine(line);
            }

            request.OnCleanupStarted();
            return Task.FromResult(new DiskSnapshotRun(ExitCode, request.Folders.Select(folder => new DiskSnapshotUnit(folder, "btrfs", Outcome(folder), Reason(folder), Detail(folder))).ToList(), Nested)
            {
                CleanupPending = CleanupPending,
            });
        }
    }
}
