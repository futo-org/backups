using FutoBackups.Core.Engine;
using FutoBackups.Linux.Platform.Helper;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class HelperDiskSnapshotsTests
{
    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(15);

    [Fact]
    public async Task ProbesOfBtrfsZfsExt4NfsAndFuseBecomeThePlanInTheFoldersOwnSpelling()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        var home = folders.Real("home");
        var pool = folders.Real("pool");
        var data = folders.Real("data");
        var linkedHome = folders.Link("linked-home", home);
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ProbeRows =
            [
                new FolderProbe(string.Empty, "btrfs", "btrfs", true, string.Empty, string.Empty,
                [
                    new NestedProbe(home + "/nas", "nfs4", "none", false, "skipped", "network", "network filesystem"),
                    new NestedProbe(home + "/drive", "fuse.rclone", "none", false, "skipped", "fuse", "FUSE filesystem"),
                    new NestedProbe(home + "/games", "btrfs", "btrfs", true, "snapshot", string.Empty, string.Empty),
                ]),
                new FolderProbe(string.Empty, "zfs", "zfs", true, string.Empty, string.Empty, []),
                new FolderProbe(string.Empty, "ext4", "none", false, "no-snapshots", "ext4 has no disk snapshots", []),
            ],
        });

        var probes = await session.Snapshots.ProbeAsync([linkedHome, pool, data], TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(
        [
            new DiskSnapshotProbe(new DiskSnapshotUnit(linkedHome, "btrfs", DiskSnapshotSource.Snapshot), []),
            new DiskSnapshotProbe(new DiskSnapshotUnit(pool, "zfs", DiskSnapshotSource.Snapshot), []),
            new DiskSnapshotProbe(new DiskSnapshotUnit(data, "ext4", DiskSnapshotSource.Live, "no-snapshots", "ext4 has no disk snapshots"), []),
        ],
        probes.Select(probe => probe with { Nested = [] }));
        Assert.Equal(
        [
            new DiskSnapshotUnit(linkedHome + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network", "network filesystem"),
            new DiskSnapshotUnit(linkedHome + "/drive", "fuse.rclone", DiskSnapshotSource.Skipped, "fuse", "FUSE filesystem"),
            new DiskSnapshotUnit(linkedHome + "/games", "btrfs", DiskSnapshotSource.Snapshot),
        ],
        probes[0].Nested);
        Assert.Equal([home, pool, data], session.Fake.Probed.Select(folder => folder.Path));
    }

    [Fact]
    public async Task AHelperThatIsNotInstalledIsMissing()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(null);

        var error = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.ProbeAsync([folders.Real("home")], TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.Equal(DiskSnapshotFailures.HelperMissing, error.Code);
    }

    [Fact]
    public async Task ACurrentProtocolAllowsAnUnrecognizedReleaseVersion()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Version = "unrecognized" });
        var home = folders.Real("home");
        var cancellation = TestContext.Current.CancellationToken;

        Assert.Single(await session.Snapshots.ProbeAsync([home], cancellation).WaitAsync(Bound, cancellation));
        await session.Snapshots.BackUpAsync(folders.Request(home), cancellation).WaitAsync(Bound, cancellation);

        Assert.Equal([home], Assert.Single(session.Fake.ProbeBatches));
        Assert.Equal(1, session.Fake.StartCalls);
    }

    [Fact]
    public async Task PendingCleanupIsPassedToTheEngineWithTheOriginalExitCode()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ExitCode = 3,
            PendingCleanup = [new HelperCleanupUnit("/dev/vg/snapshot", "snapshot removal failed")],
        });
        var cancellation = TestContext.Current.CancellationToken;

        var run = await session.Snapshots.BackUpAsync(folders.Request(folders.Real("home")), cancellation).WaitAsync(Bound, cancellation);

        Assert.True(run.CleanupPending);
        Assert.Equal(3, run.ExitCode);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(1u, null)]
    [InlineData(2u, null)]
    [InlineData(null, "org.freedesktop.DBus.Error.InvalidArgs")]
    public async Task AHelperWithTheOldProtocolIsOutdatedEvenAtTheCurrentRelease(uint? protocol, string? errorName)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            Protocol = protocol,
            ProtocolError = errorName is null ? null : (errorName, "No such property Protocol"),
        });
        var home = folders.Real("home");
        var cancellation = TestContext.Current.CancellationToken;

        var probe = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.ProbeAsync([home], cancellation).WaitAsync(Bound, cancellation));
        var backup = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.BackUpAsync(folders.Request(home), cancellation).WaitAsync(Bound, cancellation));

        Assert.Equal(DiskSnapshotFailures.HelperOutdated, probe.Code);
        Assert.Equal(DiskSnapshotFailures.HelperOutdated, backup.Code);
        Assert.Empty(session.Fake.ProbeBatches);
        Assert.Equal(0, session.Fake.StartCalls);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("2")]
    public async Task AnInvalidProtocolReplyIsACreateFailure(string? variant)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ProtocolVariant = variant,
            EmptyProtocolReply = variant is null,
        });
        var cancellation = TestContext.Current.CancellationToken;

        var probe = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.ProbeAsync([folders.Real("home")], cancellation).WaitAsync(Bound, cancellation));
        var backup = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.BackUpAsync(folders.Request(), cancellation).WaitAsync(Bound, cancellation));

        Assert.Equal(DiskSnapshotFailures.CreateFailed, probe.Code);
        Assert.Equal(DiskSnapshotFailures.CreateFailed, backup.Code);
        Assert.IsType<SnapshotHelperUnavailableException>(probe.InnerException);
        Assert.IsType<SnapshotHelperUnavailableException>(backup.InnerException);
        Assert.Empty(session.Fake.ProbeBatches);
        Assert.Equal(0, session.Fake.StartCalls);
    }

    [Theory]
    [InlineData(null, DiskSnapshotFailures.CreateFailed)]
    [InlineData("org.freedesktop.DBus.Error.NoReply", DiskSnapshotFailures.CreateFailed)]
    [InlineData("org.freedesktop.DBus.Error.InvalidArgs", DiskSnapshotFailures.CreateFailed)]
    [InlineData("org.freedesktop.DBus.Error.UnknownInterface", DiskSnapshotFailures.CreateFailed)]
    [InlineData("org.freedesktop.DBus.Error.NameHasNoOwner", DiskSnapshotFailures.HelperMissing)]
    public async Task AFailedProtocolReadUsesTheHelperFailurePath(string? errorName, string expected)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        var fake = new FakeSnapshotHelper
        {
            HoldProtocolGet = errorName is null,
            ProtocolError = errorName is null ? null : (errorName, "The property query failed"),
        };
        await using var session = await Session.StartAsync(fake, timeout: TimeSpan.FromSeconds(1));
        var cancellation = TestContext.Current.CancellationToken;

        var probe = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.ProbeAsync([], cancellation).WaitAsync(Bound, cancellation));
        var backup = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.BackUpAsync(folders.Request(), cancellation).WaitAsync(Bound, cancellation));

        Assert.Equal(expected, probe.Code);
        Assert.Equal(expected, backup.Code);
        if (errorName is null)
        {
            Assert.IsType<TimeoutException>(probe.InnerException?.InnerException);
            Assert.IsType<TimeoutException>(backup.InnerException?.InnerException);
        }

        Assert.Empty(fake.ProbeBatches);
        Assert.Equal(0, fake.StartCalls);
    }

    [Fact]
    public async Task AKernelTooOldForSnapshotsIsUnsupported()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ProbeRows = [new FolderProbe(string.Empty, "btrfs", "btrfs", false, HelperDiskSnapshots.KernelTooOld, "the kernel lacks openat2", [])],
        });

        var error = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.ProbeAsync([folders.Real("home")], TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.Equal(DiskSnapshotFailures.Unsupported, error.Code);
    }

    [Fact]
    public async Task ProbingNoFoldersOnlyChecksTheHelper()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());

        Assert.Empty(await session.Snapshots.ProbeAsync([], TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));
        Assert.Empty(Assert.Single(session.Fake.ProbeBatches));
    }

    [Fact]
    public async Task AHelperThatCannotSnapshotFailsEvenAProbeOfNoFolders()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { ProbeError = SnapshotHelper.UnsupportedError });

        var error = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.ProbeAsync([], TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.Equal(DiskSnapshotFailures.CreateFailed, error.Code);
        Assert.Contains("refused by the fake", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task CancellingAProbeStuckOpeningAFolderReturnsAtOnceAndClosesTheFolderOnceItOpens()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        var home = folders.Real("home");
        using var release = new ManualResetEventSlim();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var handed = new TaskCompletionSource<SafeFileHandle>(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var session = await Session.StartAsync(new FakeSnapshotHelper(), opener: path =>
        {
            entered.TrySetResult();
            release.Wait(Bound);
            var handle = Descriptors.OpenDirectory(path);
            handed.TrySetResult(handle);
            return handle;
        });
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

        var probing = session.Snapshots.ProbeAsync([home], cancellation.Token);
        await entered.Task.WaitAsync(Bound, TestContext.Current.CancellationToken);
        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => probing.WaitAsync(TimeSpan.FromSeconds(2), TestContext.Current.CancellationToken));
        release.Set();
        var handle = await handed.Task.WaitAsync(Bound, TestContext.Current.CancellationToken);
        for (var attempt = 0; attempt < 300 && !handle.IsClosed; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.True(handle.IsClosed);
        Assert.Empty(session.Fake.ProbeBatches);
    }

    [Theory]
    [InlineData(SnapshotHelper.UnsupportedError, DiskSnapshotFailures.CreateFailed)]
    [InlineData(SnapshotHelper.FailedError, DiskSnapshotFailures.CreateFailed)]
    [InlineData(SnapshotHelper.AccessDeniedError, DiskSnapshotFailures.NotAllowed)]
    [InlineData("org.freedesktop.DBus.Error.UnknownMethod", DiskSnapshotFailures.CreateFailed)]
    public async Task AStartTheHelperCannotRunIsUnavailableSoTheRunReadsLive(string errorName, string code)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { StartError = errorName });

        var error = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.BackUpAsync(folders.Request(), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.Equal(code, error.Code);
        Assert.Equal(1, session.Fake.StartCalls);
    }

    [Fact]
    public async Task AFolderThatCannotBeOpenedIsUnavailableBeforeAnythingIsSent()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());

        var error = await Assert.ThrowsAsync<DiskSnapshotsUnavailableException>(() => session.Snapshots.BackUpAsync(folders.Request(Path.Combine(folders.Root, "unplugged")), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.Equal(DiskSnapshotFailures.CreateFailed, error.Code);
        Assert.Equal(0, session.Fake.StartCalls);
    }

    [Fact]
    public async Task ABackupThatIsLostNeverReportsItsCleanup()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.OnCancel });
        var cleanups = 0;
        var request = folders.Request() with { OnCleanupStarted = () => Interlocked.Increment(ref cleanups) };

        var running = await StartRunningBackupAsync(session, request);
        session.Server.Dispose();
        var error = await Assert.ThrowsAsync<DiskSnapshotBackupLostException>(() => running.WaitAsync(Bound, TestContext.Current.CancellationToken));
        session.Fake.CloseOutputs();
        await Task.Delay(200, TestContext.Current.CancellationToken);

        Assert.Equal("The snapshot helper left the bus before the backup finished", error.Message);
        Assert.Equal(0, cleanups);
    }

    [Fact]
    public async Task InvalidArgumentsAreARefusalThatIsNotBusy()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { StartError = SnapshotHelper.InvalidArgsError });

        var error = await Assert.ThrowsAsync<DiskSnapshotBackupRefusedException>(() => session.Snapshots.BackUpAsync(folders.Request(), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.False(error.IsBusy);
        Assert.Empty(session.Sleeps);
    }

    [Fact]
    public async Task AProbeThatIsBusyOnceRetriesAndTheBackupUsesTheSnapshot()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        var home = folders.Real("home");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            BusyProbes = 1,
            ProbeRows = [new FolderProbe(home, "btrfs", "btrfs", true, string.Empty, string.Empty, [])],
            Outcomes = [new FolderOutcome(home, "snapshot", string.Empty, "btrfs", string.Empty, false)],
        });
        var cancellation = TestContext.Current.CancellationToken;

        var probes = await session.Snapshots.ProbeAsync([home], cancellation).WaitAsync(Bound, cancellation);
        Assert.Equal(DiskSnapshotSource.Snapshot, Assert.Single(probes).Folder.Source);
        var run = await session.Snapshots.BackUpAsync(folders.Request(home), cancellation).WaitAsync(Bound, cancellation);

        Assert.Equal(DiskSnapshotSource.Snapshot, Assert.Single(run.Folders).Source);
        Assert.Equal(HelperDiskSnapshots.BusyRetries[0], Assert.Single(session.Sleeps));
        Assert.Equal(2, session.Fake.ProbeCalls);
        Assert.Equal(1, session.Fake.StartCalls);
    }

    [Fact]
    public async Task AProbeThatStaysBusyRefusesAfterTheRetryWindow()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { BusyProbes = int.MaxValue });
        var cancellation = TestContext.Current.CancellationToken;

        var error = await Assert.ThrowsAsync<DiskSnapshotBackupRefusedException>(() => session.Snapshots.ProbeAsync([folders.Real("home")], cancellation).WaitAsync(Bound, cancellation));

        Assert.True(error.IsBusy);
        Assert.Equal(HelperDiskSnapshots.BusyRetries, session.Sleeps);
        Assert.True(session.Sleeps.Sum(delay => delay.TotalSeconds) > 22);
        Assert.Equal(HelperDiskSnapshots.BusyRetries.Count + 1, session.Fake.ProbeCalls);
        Assert.Equal(0, session.Fake.StartCalls);
    }

    [Fact]
    public async Task CancellingDuringABusyProbeRetryStopsTheWait()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var waiting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { BusyProbes = int.MaxValue }, sleep: (_, token) =>
        {
            waiting.SetResult();
            return Task.Delay(Timeout.InfiniteTimeSpan, token);
        });
        var probe = session.Snapshots.ProbeAsync([folders.Real("home")], cancellation.Token);
        await waiting.Task.WaitAsync(Bound, TestContext.Current.CancellationToken);

        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => probe.WaitAsync(Bound, TestContext.Current.CancellationToken));
        Assert.Equal(1, session.Fake.ProbeCalls);
    }

    [Fact]
    public async Task AHelperThatStaysBusyIsRetriedBrieflyThenReportedAsBusy()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { BusyStarts = int.MaxValue });

        var error = await Assert.ThrowsAsync<DiskSnapshotBackupRefusedException>(() => session.Snapshots.BackUpAsync(folders.Request(), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));

        Assert.True(error.IsBusy);
        Assert.Equal(HelperDiskSnapshots.BusyRetries, session.Sleeps);
        Assert.Equal(HelperDiskSnapshots.BusyRetries.Count + 1, session.Fake.StartCalls);
    }

    [Fact]
    public async Task AHelperStillFreeingTheLastJobsSlotStartsOnARetry()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            BusyStarts = 2,
            Outcomes = [new FolderOutcome(folders.Real("home"), "snapshot", string.Empty, "btrfs", string.Empty, false)],
        });

        var run = await session.Snapshots.BackUpAsync(folders.Request(), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(DiskSnapshotSource.Snapshot, Assert.Single(run.Folders).Source);
        Assert.Equal(HelperDiskSnapshots.BusyRetries.Take(2), session.Sleeps);
        Assert.Equal(3, session.Fake.StartCalls);
    }

    [Fact]
    public async Task AStartWhoseAnswerIsLostIsALostBackup()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WhenReleased }, TimeSpan.FromSeconds(1));

        await Assert.ThrowsAsync<DiskSnapshotBackupLostException>(() => session.Snapshots.BackUpAsync(folders.Request(), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken));
        await session.Fake.Held.WaitAsync(Bound, TestContext.Current.CancellationToken);
        session.Fake.ReleaseReply();
        await session.Fake.Cancelled.WaitAsync(Bound, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task AHelperThatLeavesTheBusDuringTheBackupIsALostBackup()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.OnCancel });

        var running = await StartRunningBackupAsync(session, folders.Request());
        session.Fake.CloseOutputs();
        session.Server.Dispose();

        var error = await Assert.ThrowsAsync<DiskSnapshotBackupLostException>(() => running.WaitAsync(Bound, TestContext.Current.CancellationToken));
        Assert.Equal("The snapshot helper left the bus before the backup finished", error.Message);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(130)]
    public async Task CancellingWhileTheSnapshotIsRemovedKeepsWhatTheHelperReports(int exitCode)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        var home = folders.Real("home");
        var linked = folders.Link("linked-home", home);
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            Timing = FinishTiming.CleanUpWhenReleased,
            StdoutLines = ["""{"message_type":"summary","snapshot_id":"abc123"}"""],
            ExitCode = exitCode,
            Outcomes = [new FolderOutcome(home, "snapshot", string.Empty, "btrfs", string.Empty, false)],
        });
        var cleanups = 0;
        var cleaning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        var request = folders.Request(linked) with
        {
            OnCleanupStarted = () =>
            {
                Interlocked.Increment(ref cleanups);
                cleaning.TrySetResult();
            },
        };

        var running = session.Snapshots.BackUpAsync(request, cancellation.Token);
        await cleaning.Task.WaitAsync(Bound, TestContext.Current.CancellationToken);
        await cancellation.CancelAsync();
        await session.Fake.Cancelled.WaitAsync(Bound, TestContext.Current.CancellationToken);
        session.Fake.FinishNow();
        var run = await running.WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(exitCode, run.ExitCode);
        Assert.Equal([new DiskSnapshotUnit(linked, "btrfs", DiskSnapshotSource.Snapshot)], run.Folders);
        Assert.Equal(1, cleanups);
    }

    [Fact]
    public async Task ASnapshotRunReportsItsUnitsInTheFoldersSpellingAndStartsTheCleanupOnce()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        var home = folders.Real("home");
        var linked = folders.Link("linked-home", home);
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            StdoutLines = ["""{"message_type":"summary","snapshot_id":"abc123"}"""],
            StderrLines = ["warning"],
            ExitCode = 3,
            Outcomes =
            [
                new FolderOutcome(home, "snapshot", string.Empty, "btrfs", string.Empty, false),
                new FolderOutcome(home + "/nas", "skipped", "network", "nfs4", "network filesystem", true),
            ],
        });
        var stdout = new List<string>();
        var stderr = new List<string>();
        var cleanups = 0;
        var request = folders.Request(linked) with { OnStdoutLine = stdout.Add, OnStderrLine = stderr.Add, OnCleanupStarted = () => Interlocked.Increment(ref cleanups) };

        var run = await session.Snapshots.BackUpAsync(request, TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(3, run.ExitCode);
        Assert.Equal([new DiskSnapshotUnit(linked, "btrfs", DiskSnapshotSource.Snapshot)], run.Folders);
        Assert.Equal([new DiskSnapshotUnit(linked + "/nas", "nfs4", DiskSnapshotSource.Skipped, "network", "network filesystem")], run.Nested);
        Assert.Equal(1, cleanups);
        Assert.Equal(session.Fake.StdoutLines, stdout);
        Assert.Equal(session.Fake.StderrLines, stderr);
        Assert.Equal(request.Writable, session.Fake.Writable.Select(folder => folder.Path));
        Assert.False(session.Fake.StartFlags.HasFlag(MessageFlags.AllowInteractiveAuthorization));
        Assert.Equal(request.Arguments, session.Fake.Arguments);
    }

    [Fact]
    public async Task ABackupKilledAsSoonAsItIsStoppedCancelsTheHelpersJobTwice()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        using var folders = new Folders();
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WindDownWhenReleased, ExitCode = 130 });
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        using var kill = new CancellationTokenSource();

        var running = await StartRunningBackupAsync(session, folders.Request() with { Kill = kill.Token }, cancellation.Token);
        await cancellation.CancelAsync();
        await kill.CancelAsync();
        await Eventually(() => session.Fake.Cancels == 2).WaitAsync(Bound, TestContext.Current.CancellationToken);
        session.Fake.FinishNow();
        var run = await running.WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(130, run.ExitCode);
        Assert.Equal(2, session.Fake.Cancels);
    }

    private static async Task Eventually(Func<bool> condition)
    {
        while (!condition())
        {
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
    }

    private static async Task<Task<DiskSnapshotRun>> StartRunningBackupAsync(Session session, DiskSnapshotRequest request, CancellationToken stop = default)
    {
        using var monitor = await session.ConnectMonitorAsync();
        var helper = session.Server.UniqueName;
        var cancellation = TestContext.Current.CancellationToken;
        var watchingHelper = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await monitor.BecomeMonitorAsync((error, message) =>
        {
            using (message)
            {
                if (error is not null) watchingHelper.TrySetException(error);
                else if (message.Message is { MessageType: MessageType.MethodCall, MemberAsString: "NameHasOwner", SignatureAsString: "s" } call
                    && call.GetBodyReader().ReadString() == helper) watchingHelper.TrySetResult();
            }
        },
        [
            new MatchRule
            {
                Type = MessageType.MethodCall,
                Interface = "org.freedesktop.DBus",
                Member = "NameHasOwner",
                Arg0 = helper,
            },
        ]).WaitAsync(Bound, cancellation);

        var running = session.Snapshots.BackUpAsync(request, stop.CanBeCanceled ? stop : cancellation);
        await watchingHelper.Task.WaitAsync(Bound, cancellation);
        Assert.False(running.IsCompleted);
        return running;
    }

    internal sealed class Folders : IDisposable
    {
        public string Root { get; } = Directory.CreateTempSubdirectory("futo-adapter-").FullName;

        public string Real(string name) => Directory.CreateDirectory(Path.Combine(Root, name)).FullName;

        public string Link(string name, string target) => Directory.CreateSymbolicLink(Path.Combine(Root, name), target).FullName;

        public DiskSnapshotRequest Request(string? folder = null) => new(
            [folder ?? Real("home")],
            [Real("cache"), Real("cache-tmp")],
            ["backup", "--json"],
            new Dictionary<string, string>(),
            _ => { },
            _ => { },
            () => { });

        public void Dispose() => Directory.Delete(Root, true);
    }

    internal sealed class Session : IAsyncDisposable
    {
        private readonly PrivateBus bus;
        private readonly DBusConnection client;

        private Session(PrivateBus bus, DBusConnection server, DBusConnection client, FakeSnapshotHelper fake, TimeSpan? timeout, Func<string, SafeFileHandle>? opener, Func<TimeSpan, CancellationToken, Task>? sleep)
        {
            this.bus = bus;
            this.client = client;
            Server = server;
            Fake = fake;
            var helper = new SnapshotHelper(client, timeout ?? TimeSpan.FromSeconds(30)) { OpenDirectory = opener ?? Descriptors.OpenDirectory };
            Snapshots = new HelperDiskSnapshots(helper, sleep ?? ((delay, _) =>
            {
                lock (Sleeps)
                {
                    Sleeps.Add(delay);
                }

                return Task.CompletedTask;
            }));
        }

        public DBusConnection Server { get; }

        public FakeSnapshotHelper Fake { get; }

        public HelperDiskSnapshots Snapshots { get; }

        public List<TimeSpan> Sleeps { get; } = [];

        public Task<DBusConnection> ConnectMonitorAsync() => bus.ConnectAsync();

        public static async Task<Session> StartAsync(FakeSnapshotHelper? fake, TimeSpan? timeout = null, Func<string, SafeFileHandle>? opener = null, Func<TimeSpan, CancellationToken, Task>? sleep = null)
        {
            var bus = await PrivateBus.StartAsync();
            var server = await bus.ConnectAsync();
            if (fake is not null)
            {
                await fake.ServeAsync(server);
            }

            var client = await bus.ConnectAsync();
            return new Session(bus, server, client, fake ?? new FakeSnapshotHelper(), timeout, opener, sleep);
        }

        public async ValueTask DisposeAsync()
        {
            Fake.CloseOutputs();
            Fake.ReleaseProtocolReads();
            client.Dispose();
            Server.Dispose();
            await bus.DisposeAsync();
        }
    }
}
