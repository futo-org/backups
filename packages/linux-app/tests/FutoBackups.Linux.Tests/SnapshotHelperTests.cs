using System.Collections;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class SnapshotHelperTests
{
    private const int PathOnlyFlag = 0x200000;
    private const int DefaultPipePages = 16;
    private const int FillerLineBytes = 80;

    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan WindDownWatch = TimeSpan.FromMilliseconds(500);

    [Fact]
    public async Task ProbeReadsEachFolderAndItsNestedUnitsThroughRealDescriptors()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        var nas = new NestedProbe("/home/alice/nas", "nfs4", "none", false, "skipped", "network", "network filesystem");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ProbeRows =
            [
                new FolderProbe(string.Empty, "btrfs", "btrfs", true, string.Empty, string.Empty, [nas]),
                new FolderProbe(string.Empty, "ext4", "none", false, "no-snapshots", "ext4 has no disk snapshots", []),
            ],
        });
        var home = session.Folder("home");
        var data = session.Folder("data");
        var missing = Path.Combine(session.Root, "missing");

        var probes = await Bounded(session.Helper.ProbeAsync([home, missing, data], TestContext.Current.CancellationToken));

        Assert.Equal([home, data], session.Fake.Probed.Select(folder => folder.Path));
        Assert.All(session.Fake.Probed, folder => Assert.NotEqual(0, folder.Flags & PathOnlyFlag));
        Assert.Equal(3, probes.Count);
        Assert.Equivalent(new FolderProbe(home, "btrfs", "btrfs", true, string.Empty, string.Empty, [nas]), probes[0], strict: true);
        Assert.Equal((missing, "none", false, "error"), (probes[1].Path, probes[1].Method, probes[1].Snapshot, probes[1].Reason));
        Assert.Contains("missing", probes[1].Detail, StringComparison.Ordinal);
        Assert.Equivalent(new FolderProbe(data, "ext4", "none", false, "no-snapshots", "ext4 has no disk snapshots", []), probes[2], strict: true);
    }

    [Fact]
    public async Task ProbeSplitsFoldersAcrossCallsThatFitTheDescriptorLimit()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var parent = session.Folder("parent");
        var children = Enumerable.Range(0, SnapshotHelper.MaxDescriptorsPerCall - 1).Select(index => session.Folder(Path.Combine("parent", $"child-{index}"))).ToArray();
        var unrelated = Enumerable.Range(0, SnapshotHelper.MaxDescriptorsPerCall + 2).Select(index => session.Folder($"folder-{index}")).ToArray();
        string[] cluster = [parent, .. children];
        string[] folders = [.. unrelated.Zip(children).SelectMany(pair => new[] { pair.First, pair.Second }), parent, .. unrelated.Skip(children.Length)];

        var probes = await Bounded(session.Helper.ProbeAsync(folders, TestContext.Current.CancellationToken));

        Assert.Equal(3, session.Fake.ProbeBatches.Count);
        Assert.All(session.Fake.ProbeBatches, batch => Assert.InRange(batch.Count, 1, SnapshotHelper.MaxDescriptorsPerCall));
        Assert.Contains(session.Fake.ProbeBatches, batch => cluster.All(batch.Contains));
        Assert.Equal(folders, probes.Select(probe => probe.Path));
    }

    [Fact]
    public async Task ProbeCanOpenMoreFoldersThanFitInItsOpenDescriptorBudget()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        const int budget = SnapshotHelper.MaxDescriptorsPerCall;
        var folders = Enumerable.Range(0, budget + 2).Select(index => session.Folder($"folder-{index}")).ToArray();
        var open = new List<SafeFileHandle>();
        var helper = new SnapshotHelper(session.Client) { OpenDirectory = OpenWithinBudget };

        var probes = await Bounded(helper.ProbeAsync(folders, TestContext.Current.CancellationToken));

        Assert.Equal(folders, probes.Select(probe => probe.Path));
        Assert.All(probes, probe => Assert.Equal("no-snapshots", probe.Reason));
        Assert.All(open, handle => Assert.True(handle.IsClosed));

        SafeFileHandle OpenWithinBudget(string path)
        {
            open.RemoveAll(handle => handle.IsClosed);
            if (open.Count == budget) throw new IOException("Too many open files");
            var handle = Descriptors.OpenDirectory(path);
            open.Add(handle);
            return handle;
        }
    }

    [Fact]
    public async Task ProbeRejectsAFolderThatResolvesDifferentlyWhenReopened()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var first = session.Folder("first");
        var second = session.Folder("second");
        var opens = 0;
        var helper = new SnapshotHelper(session.Client)
        {
            OpenDirectory = path => Descriptors.OpenDirectory(++opens == 1 ? path : second),
        };

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(helper.ProbeAsync([first], TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.ProbeBatches);
    }

    [Fact]
    public async Task ProbeOfAFolderHoldingMoreChosenFoldersThanOneCallCarriesIsUnavailableBeforeAnythingIsSent()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var parent = session.Folder("parent");
        var children = Enumerable.Range(0, SnapshotHelper.MaxDescriptorsPerCall).Select(index => session.Folder(Path.Combine("parent", $"child-{index}")));

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ProbeAsync([parent, .. children], TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.ProbeBatches);
        Assert.True(await Bounded(session.Helper.IsAvailableAsync()));
    }

    [Fact]
    public async Task ProbeOfTheRootWithMoreChosenFoldersThanOneCallCarriesIsUnavailableBeforeAnythingIsSent()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var folders = Enumerable.Range(0, SnapshotHelper.MaxDescriptorsPerCall).Select(index => session.Folder($"folder-{index}"));

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ProbeAsync(["/", .. folders], TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.ProbeBatches);
    }

    [Fact]
    public async Task ProbeCountsAFolderChosenThroughASymlinkAsInsideTheFolderItLeadsInto()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var parent = session.Folder("parent");
        var children = Enumerable.Range(0, SnapshotHelper.MaxDescriptorsPerCall - 1).Select(index => session.Folder(Path.Combine("parent", $"child-{index}")));
        var linked = Directory.CreateSymbolicLink(Path.Combine(session.Root, "linked"), session.Folder(Path.Combine("parent", "linked"))).FullName;

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ProbeAsync([parent, .. children, linked], TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.ProbeBatches);
    }

    [Fact]
    public async Task ABackupWithMoreDirectoriesThanOneCallCarriesIsUnavailableBeforeAnythingIsSent()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var folders = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerBackup).Select(index => session.Folder($"folder-{index}")).ToArray();

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.StartBackupAsync(session.Request() with { Folders = folders }, TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.Folders);
        Assert.True(await Bounded(session.Helper.IsAvailableAsync()));
    }

    [Theory]
    [InlineData(SnapshotHelper.MaxArguments + 1, 1)]
    [InlineData(2, SnapshotHelper.MaxArgumentBytes)]
    public async Task ABackupWithMoreArgumentsThanTheHelperTakesIsUnavailableBeforeAnythingIsSent(int count, int length)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var request = session.Request();
        string[] arguments = ["backup", .. Enumerable.Repeat(new string('x', length), count - 1)];

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.StartBackupAsync(request with { Arguments = arguments }, TestContext.Current.CancellationToken)));

        Assert.Equal(0, session.Fake.StartCalls);
    }

    [Fact]
    public async Task ABackupThatFillsOneCallWithDirectoriesStarts()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var request = session.Request();
        var folders = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerBackup - request.Writable.Count).Select(index => session.Folder($"folder-{index}")).ToArray();

        var backup = await Bounded(session.Helper.StartBackupAsync(request with { Folders = folders }, TestContext.Current.CancellationToken));
        await Bounded(backup.Completion);

        Assert.Equal(folders, session.Fake.Folders.Select(folder => folder.Path));
        Assert.Equal(request.Writable, session.Fake.Writable.Select(folder => folder.Path));
        Assert.Equal(SnapshotHelper.MaxDescriptorsPerCall, session.Fake.StartDescriptors);
    }

    [Fact]
    public async Task AStartThatTimesOutIsLostAndCancelledIfItStartsLate()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WhenReleased });
        var helper = new SnapshotHelper(session.Client, TimeSpan.FromSeconds(1));

        await Assert.ThrowsAsync<SnapshotHelperLostException>(() => Bounded(helper.StartBackupAsync(session.Request(), TestContext.Current.CancellationToken)));
        await Bounded(session.Fake.Held);
        Assert.True(session.Fake.ReaderClosedStdout());
        session.Fake.ReleaseReply();

        await Bounded(session.Fake.Cancelled);
        Assert.Equal(1, session.Fake.Cancels);
    }

    [Fact]
    public async Task AStalledOutputCallbackDoesNotKeepThePipeOpenOnceStartupIsCancelled()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WhenReleased, StdoutLines = ["early"] });
        var helper = new SnapshotHelper(session.Client, TimeSpan.FromSeconds(1));
        var stalled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resumed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancellation = new CancellationTokenSource();

        // The prompt bound on the start leaves cancelling as the only way it ends.
        var request = session.Request(Stall) with { AllowInteractiveAuthorization = true };
        try
        {
            var start = helper.StartBackupAsync(request, cancellation.Token);
            await Bounded(Task.WhenAll(stalled.Task, session.Fake.Held));
            await cancellation.CancelAsync();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Bounded(start));
            Assert.True(session.Fake.ReaderClosedStdout());
            Assert.False(resumed.Task.IsCompleted);
        }
        finally
        {
            resume.TrySetResult();
        }

        session.Fake.ReleaseReply();
        await Bounded(session.Fake.Cancelled);

        void Stall(string line)
        {
            stalled.TrySetResult();
            resume.Task.GetAwaiter().GetResult();
            resumed.TrySetResult();
        }
    }

    [Fact]
    public async Task CancellingWhileTheFoldersAreOpenedSendsNothing()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        using var cancellation = new CancellationTokenSource();
        var request = session.Request();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Bounded(session.Helper.StartBackupAsync(request with { Folders = new CancelsWhenOpened(request.Folders, cancellation) }, cancellation.Token)));

        Assert.Equal("0.1.0", await Bounded(session.Helper.VersionAsync()));
        Assert.Empty(session.Fake.Folders);
        Assert.Equal(0, session.Fake.StartDescriptors);
    }

    [Fact]
    public async Task ABackupStreamsBothPipesAndReportsEachFolder()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            StdoutLines = ["{\"message_type\":\"status\"}", "{\"message_type\":\"summary\"}"],
            StderrLines = ["warning: unreadable file"],
            ExitCode = 3,
            Outcomes =
            [
                new FolderOutcome("/home/alice", "snapshot", string.Empty, "btrfs", string.Empty, false),
                new FolderOutcome("/home/alice/nas", "skipped", "network", "nfs4", "network filesystem", true),
            ],
        });
        var home = session.Folder("home");
        var cache = session.Folder("cache");
        var temporary = session.Folder("tmp");
        var stdout = new Lines();
        var stderr = new Lines();
        var request = new BackupRequest(
            [home],
            [cache, temporary],
            ["backup", "--json", home],
            new Dictionary<string, string> { ["RESTIC_REPOSITORY"] = "rest:http://127.0.0.1:1/", ["TMPDIR"] = temporary },
            stdout.Add,
            stderr.Add);

        var backup = await Bounded(session.Helper.StartBackupAsync(request, TestContext.Current.CancellationToken));
        var result = await Bounded(backup.Completion);

        Assert.Equal(FakeSnapshotHelper.JobPath, backup.Job);
        Assert.Equal(3, result.ExitCode);
        Assert.Equivalent(session.Fake.Outcomes, result.Folders, strict: true);
        Assert.Equal(session.Fake.StdoutLines, stdout.All);
        Assert.Equal(session.Fake.StderrLines, stderr.All);
        Assert.Equal([home], session.Fake.Folders.Select(folder => folder.Path));
        Assert.Equal([cache, temporary], session.Fake.Writable.Select(folder => folder.Path));
        Assert.All(session.Fake.Folders.Concat(session.Fake.Writable), folder => Assert.NotEqual(0, folder.Flags & PathOnlyFlag));
        Assert.Equal(request.Arguments, session.Fake.Arguments);
        Assert.Equivalent(request.Environment, session.Fake.Environment, strict: true);
    }

    [Fact]
    public async Task AFinishedSignalSentBeforeTheReplyIsNotLost()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            Timing = FinishTiming.BeforeReply,
            StdoutLines = ["done"],
            ExitCode = 0,
            Outcomes = [new FolderOutcome("/home/alice", "live", "no-snapshots", "ext4", "ext4 has no disk snapshots", false)],
        });
        var stdout = new Lines();

        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add), TestContext.Current.CancellationToken));
        var result = await Bounded(backup.Completion);

        Assert.Equal(0, result.ExitCode);
        Assert.Equal("no-snapshots", Assert.Single(result.Folders).Reason);
        Assert.Equal(["done"], stdout.All);
    }

    [Fact]
    public async Task OutputLargerThanAPipeWrittenBeforeTheReplyIsAllDelivered()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            Timing = FinishTiming.BeforeReply,
            StdoutLines = PastAPipeBuffer("status"),
            StderrLines = PastAPipeBuffer("warning"),
        });
        var stdout = new Lines();
        var stderr = new Lines();

        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add, stderr.Add), TestContext.Current.CancellationToken));
        var result = await Bounded(backup.Completion);

        Assert.Equal(0, result.ExitCode);
        Assert.Equal(session.Fake.StdoutLines, stdout.All);
        Assert.Equal(session.Fake.StderrLines, stderr.All);
    }

    [Fact]
    public async Task AFinishedSignalFromAnotherConnectionIsIgnored()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.OnCancel, StdoutLines = ["started"], ExitCode = 3 });
        using var intruder = await session.Bus.ConnectAsync();
        var stdout = new Lines();
        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add), TestContext.Current.CancellationToken));
        await Bounded(stdout.SeenAsync("started"));

        FakeSnapshotHelper.SendFinished(intruder, session.Client.UniqueName!, 0, []);
        await Bounded(Task.Run(intruder.ListServicesAsync));
        session.Fake.FinishNow();

        Assert.Equal(3, (await Bounded(backup.Completion)).ExitCode);
    }

    [Fact]
    public async Task CancellingCallsCancelAndWaitsForTheJobToWindDown()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WindDownWhenReleased, StdoutLines = ["started"], ExitCode = 130 });
        var stdout = new Lines();
        var stderr = new Lines();
        using var cancellation = new CancellationTokenSource();
        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add, stderr.Add), cancellation.Token));
        await Bounded(stdout.SeenAsync("started"));

        await cancellation.CancelAsync();
        await Bounded(session.Fake.Cancelled);
        await Bounded(stderr.SeenAsync(FakeSnapshotHelper.InterruptedLine));

        Assert.NotSame(backup.Completion, await Task.WhenAny(backup.Completion, Task.Delay(WindDownWatch, TestContext.Current.CancellationToken)));
        session.Fake.FinishNow();
        Assert.Equal(130, (await Bounded(backup.Completion)).ExitCode);
        Assert.Equal(1, session.Fake.Cancels);
        Assert.Equal([FakeSnapshotHelper.InterruptedLine], stderr.All);
    }

    [Fact]
    public async Task AStartStoppedAndKilledBeforeItsReplyIsCancelledTwiceOnceItStarts()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WhenReleased });
        using var cancellation = new CancellationTokenSource();
        using var kill = new CancellationTokenSource();
        var start = session.Helper.StartBackupAsync(session.Request() with { Kill = kill.Token }, cancellation.Token);
        await Bounded(session.Fake.Held);

        await cancellation.CancelAsync();
        await kill.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Bounded(start));
        session.Fake.ReleaseReply();

        await Bounded(Eventually(() => session.Fake.Cancels == 2));
    }

    [Fact]
    public async Task AKillWhileTheJobWindsDownCancelsItAgain()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WindDownWhenReleased, StdoutLines = ["started"], ExitCode = 130 });
        var stdout = new Lines();
        using var cancellation = new CancellationTokenSource();
        using var kill = new CancellationTokenSource();
        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add) with { Kill = kill.Token }, cancellation.Token));
        await Bounded(stdout.SeenAsync("started"));
        await cancellation.CancelAsync();
        await Bounded(session.Fake.Cancelled);

        await kill.CancelAsync();
        await Bounded(Eventually(() => session.Fake.Cancels == 2));
        session.Fake.FinishNow();

        Assert.Equal(130, (await Bounded(backup.Completion)).ExitCode);
        Assert.Equal(2, session.Fake.Cancels);
    }

    [Fact]
    public async Task AKillWithoutAStopCancelsTheJobAndEscalatesAtOnce()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WindDownWhenReleased, StdoutLines = ["started"], ExitCode = 130 });
        var stdout = new Lines();
        using var kill = new CancellationTokenSource();
        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add) with { Kill = kill.Token }, TestContext.Current.CancellationToken));
        await Bounded(stdout.SeenAsync("started"));

        await kill.CancelAsync();
        await Bounded(Eventually(() => session.Fake.Cancels == 2));
        session.Fake.FinishNow();

        Assert.Equal(130, (await Bounded(backup.Completion)).ExitCode);
        Assert.Equal(2, session.Fake.Cancels);
    }

    [Fact]
    public async Task AJobThatNeverWindsDownIsGivenUpOnceTheCancelGraceAndTheCallTimeoutHavePassed()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.WindDownWhenReleased, StdoutLines = ["started"], ExitCode = 130 });
        var helper = new SnapshotHelper(session.Client, TimeSpan.FromSeconds(1)) { CancelGrace = TimeSpan.FromMilliseconds(500) };
        var stdout = new Lines();
        using var cancellation = new CancellationTokenSource();
        var backup = await Bounded(helper.StartBackupAsync(session.Request(stdout.Add), cancellation.Token));
        await Bounded(stdout.SeenAsync("started"));
        var clock = System.Diagnostics.Stopwatch.StartNew();

        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Bounded(backup.Completion));
        Assert.True(clock.Elapsed >= TimeSpan.FromMilliseconds(1400), $"gave up after {clock.Elapsed}");
        Assert.Equal(1, session.Fake.Cancels);
        Assert.Equal(TimeSpan.FromSeconds(30), session.Helper.CancelGrace);
    }

    [Fact]
    public async Task AHelperThatLeavesTheBusMidJobFailsTheBackup()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Timing = FinishTiming.OnCancel, StdoutLines = ["started"] });
        var stdout = new Lines();
        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add), TestContext.Current.CancellationToken));
        await Bounded(stdout.SeenAsync("started"));

        session.Server.Dispose();

        await Assert.ThrowsAsync<SnapshotHelperLostException>(() => Bounded(backup.Completion));
        await Bounded(Eventually(session.Fake.ReaderClosedStdout));
        Assert.DoesNotContain("still writing", stdout.All);
    }

    [Fact]
    public async Task ABusNoReplyMeansTheStartIsUncertainNotUnavailable()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { StartError = "org.freedesktop.DBus.Error.NoReply" });

        await Assert.ThrowsAsync<SnapshotHelperLostException>(() => Bounded(session.Helper.StartBackupAsync(session.Request(), TestContext.Current.CancellationToken)));
    }

    [Theory]
    [InlineData(SnapshotHelper.UnsupportedError)]
    [InlineData(SnapshotHelper.FailedError)]
    public async Task UnsupportedAndFailedMeanTheHelperIsUnavailable(string error)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { StartError = error });

        var thrown = await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.StartBackupAsync(session.Request(), TestContext.Current.CancellationToken)));

        Assert.Equal(error, thrown.ErrorName);
    }

    [Theory]
    [InlineData(SnapshotHelper.AccessDeniedError)]
    [InlineData(SnapshotHelper.InvalidArgsError)]
    [InlineData(SnapshotHelper.BusyError)]
    public async Task RefusalsKeepTheirErrorName(string error)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { StartError = error });

        var thrown = await Assert.ThrowsAsync<SnapshotHelperRefusedException>(() => Bounded(session.Helper.StartBackupAsync(session.Request(), TestContext.Current.CancellationToken)));

        Assert.Equal(error, thrown.ErrorName);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task InteractiveAuthorizationIsAllowedOnlyWhenAsked(bool allow)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());

        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request() with { AllowInteractiveAuthorization = allow }, TestContext.Current.CancellationToken));
        await Bounded(backup.Completion);

        Assert.Equal(allow, session.Fake.StartFlags.HasFlag(MessageFlags.AllowInteractiveAuthorization));
    }

    [Theory]
    [InlineData(true, null, true)]
    [InlineData(false, null, false)]
    [InlineData(true, SnapshotHelper.AccessDeniedError, false)]
    public async Task ConfirmingTheOwnerReportsWhetherTheyAuthenticated(bool confirms, string? error, bool expected)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Confirms = confirms, ConfirmError = error });

        var confirmed = await Bounded(session.Helper.ConfirmOwnerAsync("Show the recovery key"));

        Assert.Equal(expected, confirmed);
        Assert.Equal(["Show the recovery key"], session.Fake.ConfirmReasons);
    }

    [Fact]
    public async Task ConfirmingTheOwnerWithoutAnAuthenticationAgentIsUnavailableRatherThanDeclined()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { ConfirmError = SnapshotHelper.NoAgentError });

        var unavailable = await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ConfirmOwnerAsync("Show the recovery key")));

        Assert.Equal(SnapshotHelper.NoAgentError, unavailable.ErrorName);
        Assert.True(OwnerConfirmation.CannotAsk(unavailable));
    }

    [Fact]
    public async Task AHelperThatPredatesConfirmOwnerIsUnavailable()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { KnowsConfirmOwner = false });

        var unavailable = await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ConfirmOwnerAsync("Show the recovery key")));

        Assert.Equal("org.freedesktop.DBus.Error.UnknownMethod", unavailable.ErrorName);
        Assert.True(OwnerConfirmation.CannotAsk(unavailable));
    }

    [Theory]
    [InlineData("confirms", false, OwnerCheck.Confirmed, false)]
    [InlineData("declines", true, OwnerCheck.Declined, false)]
    [InlineData("access-denied", true, OwnerCheck.Declined, false)]
    [InlineData("no-agent", true, OwnerCheck.Confirmed, true)]
    [InlineData("no-agent", false, OwnerCheck.Declined, true)]
    [InlineData("missing", true, OwnerCheck.Confirmed, true)]
    [InlineData("missing", false, OwnerCheck.Declined, true)]
    [InlineData("outdated", true, OwnerCheck.Confirmed, true)]
    [InlineData("failed", true, OwnerCheck.Unavailable, false)]
    public async Task TheOwnerCheckOverTheBusMapsEveryHelperAnswer(string helper, bool agrees, OwnerCheck expected, bool asks)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(helper switch
        {
            "confirms" => new FakeSnapshotHelper { Confirms = true },
            "declines" => new FakeSnapshotHelper { Confirms = false },
            "access-denied" => new FakeSnapshotHelper { Confirms = true, ConfirmError = SnapshotHelper.AccessDeniedError },
            "no-agent" => new FakeSnapshotHelper { Confirms = true, ConfirmError = SnapshotHelper.NoAgentError },
            "outdated" => new FakeSnapshotHelper { KnowsConfirmOwner = false },
            "failed" => new FakeSnapshotHelper { Confirms = true, ConfirmError = SnapshotHelper.FailedError },
            _ => null,
        });
        var asked = false;

        var check = await Bounded(OwnerConfirmation.CheckAsync(session.Helper.ConfirmOwnerAsync, Text.KeyWantsToShow, () => Task.FromResult(true), () =>
        {
            asked = true;
            return Task.FromResult(agrees);
        }));

        Assert.Equal(expected, check);
        Assert.Equal(asks, asked);
    }

    [Fact]
    public async Task AnInstalledHelperIsAvailableAndReportsItsVersion()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Version = "1.2.3" });

        Assert.True(await Bounded(session.Helper.IsAvailableAsync()));
        Assert.Equal("1.2.3", await Bounded(session.Helper.VersionAsync()));
    }

    [Fact]
    public async Task AMissingHelperIsUnavailableEverywhere()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(null);
        var folder = session.Folder("home");

        Assert.False(await Bounded(session.Helper.IsAvailableAsync()));
        Assert.Null(await Bounded(session.Helper.VersionAsync()));
        var probe = await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ProbeAsync([folder], TestContext.Current.CancellationToken)));
        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.StartBackupAsync(session.Request(), TestContext.Current.CancellationToken)));
        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ConfirmOwnerAsync(string.Empty)));
        Assert.Equal("org.freedesktop.DBus.Error.ServiceUnknown", probe.ErrorName);
    }

    private static string[] PastAPipeBuffer(string label) =>
        Enumerable.Range(0, 4 * DefaultPipePages * Environment.SystemPageSize / FillerLineBytes).Select(index => $"{label} {index:D6} {new string('x', FillerLineBytes)}").ToArray();

    private static async Task Eventually(Func<bool> condition)
    {
        while (!condition())
        {
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
    }

    private static Task Bounded(Task task) => task.WaitAsync(Bound, TestContext.Current.CancellationToken);

    private static Task<T> Bounded<T>(Task<T> task) => task.WaitAsync(Bound, TestContext.Current.CancellationToken);

    private sealed class CancelsWhenOpened(IReadOnlyList<string> folders, CancellationTokenSource cancellation) : IReadOnlyList<string>
    {
        public int Count => folders.Count;

        public string this[int index] => folders[index];

        public IEnumerator<string> GetEnumerator()
        {
            cancellation.Cancel();
            return folders.GetEnumerator();
        }

        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }

    private sealed class Lines
    {
        private readonly Lock gate = new();
        private readonly List<string> received = [];
        private readonly List<(string Line, TaskCompletionSource Seen)> waiting = [];

        public IReadOnlyList<string> All
        {
            get
            {
                lock (gate)
                {
                    return received.ToArray();
                }
            }
        }

        public void Add(string line)
        {
            lock (gate)
            {
                received.Add(line);
                foreach (var waiter in waiting.Where(waiter => waiter.Line == line))
                {
                    waiter.Seen.TrySetResult();
                }
            }
        }

        public Task SeenAsync(string line)
        {
            lock (gate)
            {
                if (received.Contains(line)) return Task.CompletedTask;
                var seen = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                waiting.Add((line, seen));
                return seen.Task;
            }
        }
    }

    private sealed class Session : IAsyncDisposable
    {
        private Session(PrivateBus bus, DBusConnection server, DBusConnection client, FakeSnapshotHelper fake)
        {
            Bus = bus;
            Server = server;
            Client = client;
            Fake = fake;
            Helper = new SnapshotHelper(client, CallTimeout);
            Root = Directory.CreateTempSubdirectory("futo-helper-").FullName;
        }

        public PrivateBus Bus { get; }

        public DBusConnection Server { get; }

        public DBusConnection Client { get; }

        public FakeSnapshotHelper Fake { get; }

        public SnapshotHelper Helper { get; }

        public string Root { get; }

        public static async Task<Session> StartAsync(FakeSnapshotHelper? fake)
        {
            var bus = await PrivateBus.StartAsync();
            DBusConnection? server = null;
            DBusConnection? client = null;
            try
            {
                server = await bus.ConnectAsync();
                if (fake is not null)
                {
                    await fake.ServeAsync(server);
                }

                client = await bus.ConnectAsync();
                return new Session(bus, server, client, fake ?? new FakeSnapshotHelper());
            }
            catch
            {
                client?.Dispose();
                server?.Dispose();
                await bus.DisposeAsync();
                throw;
            }
        }

        public string Folder(string name) => Directory.CreateDirectory(Path.Combine(Root, name)).FullName;

        public BackupRequest Request(Action<string>? onStdoutLine = null, Action<string>? onStderrLine = null) => new(
            [Folder("home")],
            [Folder("cache")],
            ["backup", "--json"],
            new Dictionary<string, string>(),
            onStdoutLine ?? (_ => { }),
            onStderrLine ?? (_ => { }));

        public async ValueTask DisposeAsync()
        {
            Fake.CloseOutputs();
            Client.Dispose();
            Server.Dispose();
            await Bus.DisposeAsync();
            Directory.Delete(Root, true);
        }
    }
}
