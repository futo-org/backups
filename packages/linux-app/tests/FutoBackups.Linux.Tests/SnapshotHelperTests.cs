using System.Collections;
using System.Text;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class SnapshotHelperTests
{
    private const int PathOnlyFlag = 0x200000;
    private const int CloseOnExecFlag = 0x80000;
    private const int FillerLineBytes = 80;

    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan WindDownWatch = TimeSpan.FromMilliseconds(500);

    [Theory]
    [InlineData("/usr/lib/futo-backups/futo-backups", true)]
    [InlineData("/usr/lib/futo-backups/futo-backups-cli", true)]
    [InlineData("/usr/libexec/futo-backups/futo-backups-cli", true)]
    [InlineData("/usr/libexec/futo-backups-dev/futo-backups-cli", false)]
    [InlineData("/opt/futo-backups/futo-backups-cli", false)]
    public void DiagnosticsRecognizeThePackageInstallDirectories(string path, bool packaged) =>
        Assert.Equal(packaged, LinuxDiagnosticReport.IsSystemPackage(path));

    [Fact]
    public async Task DiagnosticsReadThePrivateHelperAndOmitCredentials()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        var nested = new NestedProbe("/parent/nested", "nfs4", "none", false, "skipped", "network", "network filesystem");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ProbeRows = [new FolderProbe(string.Empty, "btrfs", "btrfs", true, string.Empty, string.Empty, [nested])],
            RecentLog = ["recent helper event", "server_token=mock-server-token"],
        });
        var appLog = Enumerable.Repeat("earlier line", 2).Concat(Enumerable.Repeat("current app event", 199))
            .Append("RESTIC_PASSWORD=mock-password").ToArray();
        var report = new LinuxDiagnosticReport(session.Helper, () => appLog)
        {
            ReadMountInfo = () => "1 0 0:1 / / rw,nosuid - cifs //server/share rw,username=mock-user,password=mock-password,vers=3.1.1\n"u8.ToArray(),
        };
        var context = new DiagnosticContext("1.2.3", [session.Folder("parent")], true, DateTimeOffset.UnixEpoch, null,
            "request failed at https://username:secret@example.invalid/?query=secret");
        var lines = await Bounded(report.CollectAsync(context, TestContext.Current.CancellationToken));

        Assert.Contains("App version: 1.2.3", lines);
        Assert.Contains($"Kernel: {File.ReadAllText("/proc/sys/kernel/osrelease").Trim()}", lines);
        Assert.Contains("Helper version: 0.1.0", lines);
        Assert.Contains(FormattableString.Invariant($"Helper protocol: {session.Fake.Protocol}"), lines);
        Assert.Contains("Folder 1 probe method: btrfs", lines);
        Assert.Contains("Folder 1 nested unit 1 source: skipped", lines);
        Assert.Contains("Folder 1 mount source: //server/share", lines);
        Assert.Contains("Folder 1 mount options: rw,nosuid,vers=3.1.1", lines);
        Assert.Contains("Snapshot notice: 1970-01-01T00:00:00.0000000+00:00", lines);
        Assert.Contains("recent helper event", lines);
        Assert.Equal(199, lines.Count(line => line == "current app event"));
        Assert.DoesNotContain("earlier line", lines);
        Assert.DoesNotContain(lines, line => line.Contains("mock-", StringComparison.Ordinal) || line.Contains("example.invalid", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("ftp://alice:abc'def@example.org/", "abc'def", "example.org")]
    [InlineData("rest:https://u:pa'ss@host/repo", "pa'ss", "host/repo")]
    public async Task DiagnosticsOmitCredentialedUrlsContainingApostrophes(string url, string password, string host)
    {
        using var folder = new DiagnosticFolder();
        var report = new LinuxDiagnosticReport(null, () => [])
        {
            ReadMountInfo = () => MountInfo($"fuse#{url}"),
        };
        var shown = new DiagnosticContext("1", [folder.Path], false, null, null, $"request failed at {url}");
        foreach (var context in new[] { shown, shown with { PathRedactor = new PathRedactor() } })
        {
            var lines = await Bounded(report.CollectAsync(context, TestContext.Current.CancellationToken));

            Assert.Contains("Last error: request failed at <URL omitted>", lines);
            Assert.Contains(lines, line => line.StartsWith("Folder 1 mount source: ", StringComparison.Ordinal));
            var text = string.Join('\n', lines);
            Assert.DoesNotContain(password, text, StringComparison.Ordinal);
            Assert.DoesNotContain(host, text, StringComparison.Ordinal);
        }
    }

    [Theory]
    [InlineData("gdrive:Clients/Acme")]
    [InlineData("nas:clients/x")]
    [InlineData("tank/clients/x")]
    [InlineData("nas-alice.internal:/exports/alice")]
    public async Task DiagnosticsHideTheWholeMountSourceWhenNamesAreOff(string source)
    {
        using var folder = new DiagnosticFolder();
        var report = new LinuxDiagnosticReport(null, () => []) { ReadMountInfo = () => MountInfo(source) };
        var shown = new DiagnosticContext("1", [folder.Path], false, null, null, null);
        var redactor = new PathRedactor();

        var visible = await Bounded(report.CollectAsync(shown, TestContext.Current.CancellationToken));
        var hidden = await Bounded(report.CollectAsync(shown with { PathRedactor = redactor }, TestContext.Current.CancellationToken));

        Assert.Contains($"Folder 1 mount source: {source}", visible);
        Assert.Contains($"Folder 1 mount source: {redactor.OpaquePlaceholder(source)}", hidden);
        Assert.Contains("Folder 1 mount options: rw,nosuid", hidden);
        Assert.DoesNotContain(source, string.Join('\n', hidden), StringComparison.Ordinal);
    }

    [Fact]
    public async Task DiagnosticsHideUnstructuredHelperLinesUnlessPathSharingIsEnabled()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        const string cleanup = "backup 0123456789abcdef: tank/private-client/project@futo-backups-0123456789abcdef: snapshot has a hold";
        const string continuation = "cannot destroy private-pool/client: dataset is busy";
        const string exit = "backup 0123456789abcdef exited with code 0";
        const string probe = "probe completed for 2 folders";
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            RecentLog = [probe, exit, cleanup, continuation, $"{exit} private-pool/client", "server_token=mock-server-token"],
        });
        var report = new LinuxDiagnosticReport(session.Helper, () => []);
        var shown = new DiagnosticContext("1", [], true, null, null, null);
        var redactor = new PathRedactor();

        var visible = await Bounded(report.CollectAsync(shown, TestContext.Current.CancellationToken));
        var hidden = await Bounded(report.CollectAsync(shown with { PathRedactor = redactor }, TestContext.Current.CancellationToken));

        Assert.Contains(continuation, visible);
        Assert.Contains(visible, line => line.Contains("private-client", StringComparison.Ordinal));
        Assert.Contains(exit, hidden);
        Assert.Contains(probe, hidden);
        Assert.Contains(redactor.OpaquePlaceholder(cleanup), hidden);
        Assert.Contains(redactor.OpaquePlaceholder(continuation), hidden);
        Assert.DoesNotContain(hidden, line => line.Contains("private-", StringComparison.Ordinal));
        Assert.DoesNotContain(visible.Concat(hidden), line => line.Contains("mock-server-token", StringComparison.Ordinal));
    }

    [Fact]
    public async Task DiagnosticsHidePoolNamesInFolderAndNestedProbeDetails()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        const string detail = "thin pool private-client/project-pool is 95% full";
        const string nestedDetail = "thin pool private-team/other-pool is 91% full";
        var nested = new NestedProbe("/parent/nested", "xfs", "none", false, "live", "pool-full", nestedDetail);
        var probe = new FolderProbe("", "xfs", "none", false, "pool-full", detail, [nested]);
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { ProbeRows = [probe, probe] });
        var report = new LinuxDiagnosticReport(session.Helper, () => []) { ReadMountInfo = () => MountInfo("tmpfs") };
        var shown = new DiagnosticContext("1", [session.Folder("parent")], true, null, null, null);
        var redactor = new PathRedactor();

        var visible = await Bounded(report.CollectAsync(shown, TestContext.Current.CancellationToken));
        var hidden = await Bounded(report.CollectAsync(shown with { PathRedactor = redactor }, TestContext.Current.CancellationToken));

        Assert.Contains($"Folder 1 probe detail: {detail}", visible);
        Assert.Contains($"Folder 1 nested unit 1 detail: {nestedDetail}", visible);
        Assert.Contains("Folder 1 probe reason: pool-full", hidden);
        Assert.Contains("Folder 1 nested unit 1 reason: pool-full", hidden);
        Assert.Contains($"Folder 1 probe detail: {redactor.OpaquePlaceholder(detail)}", hidden);
        Assert.Contains($"Folder 1 nested unit 1 detail: {redactor.OpaquePlaceholder(nestedDetail)}", hidden);
        Assert.DoesNotContain(hidden, line => line.Contains("private-", StringComparison.Ordinal));
    }

    [Fact]
    public async Task DiagnosticsReplaceEntireFolderAndNestedUnitPaths()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        const string nestedPath = "/home/alice/Clients: Acme/vm";
        var nested = new NestedProbe(nestedPath, "ext4", "none", false, "live", "no-snapshots", "");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            ProbeRows = [new FolderProbe("", "btrfs", "btrfs", true, "", "", [nested])],
        });
        var folders = new[] { session.Folder("Clients: Acme Merger"), session.Folder(".alice") };
        var redactor = new PathRedactor();
        var context = new DiagnosticContext("1", folders, true, null, null, null) { PathRedactor = redactor };
        var report = new LinuxDiagnosticReport(session.Helper, () => []) { ReadMountInfo = () => MountInfo("tank/alice") };

        var lines = await Bounded(report.CollectAsync(context, TestContext.Current.CancellationToken));

        Assert.Contains($"Folder 1: {redactor.OpaquePlaceholder(folders[0])}", lines);
        Assert.Contains($"Folder 2: {redactor.OpaquePlaceholder(folders[1])}", lines);
        Assert.Contains($"Folder 1 nested unit 1: {redactor.OpaquePlaceholder(nestedPath)}", lines);
        Assert.DoesNotContain(lines, line => line.Contains("Acme", StringComparison.Ordinal) || line.Contains("alice", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RepeatedReportsReuseBlockedReadsForTheSameFolder()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var folder = session.Folder("hung");
        using var release = new ManualResetEventSlim();
        var mountOpens = 0;
        var probeOpens = 0;
        var mountOpened = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var probeOpened = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var helper = new SnapshotHelper(session.Client, CallTimeout)
        {
            OpenDirectory = path => Open(path, ref probeOpens, probeOpened),
        };
        var report = new LinuxDiagnosticReport(helper, () => [])
        {
            OpenDirectory = path => Open(path, ref mountOpens, mountOpened),
            ReadMountInfo = () => MountInfo("tank/clients"),
        };
        var context = new DiagnosticContext("1", [folder], true, null, null, null);
        try
        {
            var first = await Bounded(report.CollectAsync(context, TestContext.Current.CancellationToken));
            var second = await Bounded(report.CollectAsync(context, TestContext.Current.CancellationToken));

            Assert.Contains("Folder 1 mount: timed out", first);
            Assert.Contains("Probe: timed out", first);
            Assert.Contains("Folder 1 mount: timed out", second);
            Assert.Contains("Probe: timed out", second);
            Assert.Equal(1, Volatile.Read(ref mountOpens));
            Assert.Equal(1, Volatile.Read(ref probeOpens));
        }
        finally
        {
            release.Set();
            await Bounded(Task.WhenAll(mountOpened.Task, probeOpened.Task));
        }

        SafeFileHandle Open(string path, ref int calls, TaskCompletionSource opened)
        {
            Interlocked.Increment(ref calls);
            release.Wait(TestContext.Current.CancellationToken);
            try
            {
                return Descriptors.OpenDirectory(path);
            }
            finally
            {
                opened.TrySetResult();
            }
        }
    }

    private static byte[] MountInfo(string source) =>
        Encoding.UTF8.GetBytes($"1 0 0:1 / / rw,nosuid - fuse {source} rw,password=private-value\n");

    [Fact]
    public async Task AHelperPropertyThatNeverAnswersLeavesTheOtherDiagnosticSections()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { HoldProtocolGet = true, RecentLog = ["log arrived"] });
        var report = new LinuxDiagnosticReport(session.Helper, () => []);
        var context = new DiagnosticContext("1.2.3", [], false, null, null, null);

        var lines = await Bounded(report.CollectAsync(context, TestContext.Current.CancellationToken));

        Assert.Contains("Helper protocol: timed out", lines);
        Assert.Contains("log arrived", lines);
        Assert.Contains("Disk snapshots enabled: False", lines);
    }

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

        Assert.Equal(("h", 1), session.Fake.ProbeMessage);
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
        var children = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerProbe - 1).Select(index => session.Folder(Path.Combine("parent", $"child-{index}"))).ToArray();
        var unrelated = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerProbe + 2).Select(index => session.Folder($"folder-{index}")).ToArray();
        string[] cluster = [parent, .. children];
        string[] folders = [.. unrelated.Zip(children).SelectMany(pair => new[] { pair.First, pair.Second }), parent, .. unrelated.Skip(children.Length)];

        var probes = await Bounded(session.Helper.ProbeAsync(folders, TestContext.Current.CancellationToken));

        Assert.Equal(3, session.Fake.ProbeBatches.Count);
        Assert.All(session.Fake.ProbeBatches, batch => Assert.InRange(batch.Count, 1, SnapshotHelper.MaxDirectoriesPerProbe));
        Assert.Contains(session.Fake.ProbeBatches, batch => cluster.All(batch.Contains));
        Assert.Equal(folders, probes.Select(probe => probe.Path));
    }

    [Fact]
    public async Task ProbeCanOpenMoreFoldersThanFitInItsOpenDescriptorBudget()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        const int budget = SnapshotHelper.MaxDirectoriesPerProbe;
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
        var children = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerProbe).Select(index => session.Folder(Path.Combine("parent", $"child-{index}")));

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ProbeAsync([parent, .. children], TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.ProbeBatches);
        Assert.True(await Bounded(session.Helper.IsAvailableAsync()));
    }

    [Fact]
    public async Task ProbeOfTheRootWithMoreChosenFoldersThanOneCallCarriesIsUnavailableBeforeAnythingIsSent()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var folders = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerProbe).Select(index => session.Folder($"folder-{index}"));

        await Assert.ThrowsAsync<SnapshotHelperUnavailableException>(() => Bounded(session.Helper.ProbeAsync(["/", .. folders], TestContext.Current.CancellationToken)));

        Assert.Empty(session.Fake.ProbeBatches);
    }

    [Fact]
    public async Task ProbeCountsAFolderChosenThroughASymlinkAsInsideTheFolderItLeadsInto()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper());
        var parent = session.Folder("parent");
        var children = Enumerable.Range(0, SnapshotHelper.MaxDirectoriesPerProbe - 1).Select(index => session.Folder(Path.Combine("parent", $"child-{index}")));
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
        Assert.Equal("hhhasa{ss}", session.Fake.StartSignature);
        Assert.Equal(3, session.Fake.StartDescriptors);
        Assert.All(session.Fake.Folders.Concat(session.Fake.Writable), directory => Assert.NotEqual(0, directory.Flags & PathOnlyFlag));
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
    public async Task AStalledOutputCallbackDoesNotKeepTheStreamOpenOnceStartupIsCancelled()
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
    public void OutputSocketsAreOneWayAndCloseOnExec()
    {
        var channel = Descriptors.OpenOutputChannel();
        using var reader = channel.Read;
        using var writer = channel.Write;
        Assert.NotEqual(0, FakeSnapshotHelper.DescriptorFlags(reader) & CloseOnExecFlag);
        Assert.NotEqual(0, FakeSnapshotHelper.DescriptorFlags(writer) & CloseOnExecFlag);
        var data = new byte[1];
        Assert.True(Descriptors.WaitReadable(writer, 0));
        Assert.Equal(0, RandomAccess.Read(writer, data, 0));
        Assert.Throws<IOException>(() => RandomAccess.Write(reader, "x"u8, 0));

        RandomAccess.Write(writer, "y"u8, 0);
        Assert.True(Descriptors.WaitReadable(reader, 0));
        Assert.Equal(1, RandomAccess.Read(reader, data, 0));
        Assert.Equal((byte)'y', data[0]);
        writer.Dispose();
        Assert.True(Descriptors.WaitReadable(reader, 0));
        Assert.Equal(0, RandomAccess.Read(reader, data, 0));
    }

    [Fact]
    public async Task ABackupStreamsBothOutputSocketsAndReportsEachFolder()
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
        var cleanup = Assert.IsType<HelperCleanup>(result.Cleanup);
        Assert.Equal("removed", cleanup.Status);
        Assert.Empty(cleanup.Units);
        Assert.StartsWith("socket:[", session.Fake.StdoutTarget, StringComparison.Ordinal);
        Assert.StartsWith("socket:[", session.Fake.StderrTarget, StringComparison.Ordinal);
        Assert.NotEqual(session.Fake.StdoutTarget, session.Fake.StderrTarget);
        Assert.Equal(session.Fake.StdoutLines, stdout.All);
        Assert.Equal(session.Fake.StderrLines, stderr.All);
        Assert.Equal([home], session.Fake.Folders.Select(folder => folder.Path));
        Assert.Equal([cache, temporary], session.Fake.Writable.Select(folder => folder.Path));
        Assert.All(session.Fake.Folders.Concat(session.Fake.Writable), folder => Assert.NotEqual(0, folder.Flags & PathOnlyFlag));
        Assert.Equal(request.Arguments, session.Fake.Arguments);
        Assert.Equivalent(request.Environment, session.Fake.Environment, strict: true);
    }

    [Fact]
    public async Task CleanupArrivingBeforeFinishedAndTheStartReplyIsAttached()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            Timing = FinishTiming.BeforeReply,
            StdoutLines = ["done"],
            ExitCode = 0,
            PendingCleanup = [new HelperCleanupUnit("tank/home@futo-backups-0123456789abcdef", "ZFS pool is not imported")],
            Outcomes = [new FolderOutcome("/home/alice", "live", "no-snapshots", "ext4", "ext4 has no disk snapshots", false)],
        });
        var stdout = new Lines();

        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(stdout.Add), TestContext.Current.CancellationToken));
        var result = await Bounded(backup.Completion);

        Assert.Equal(0, result.ExitCode);
        Assert.Equal("no-snapshots", Assert.Single(result.Folders).Reason);
        var cleanup = Assert.IsType<HelperCleanup>(result.Cleanup);
        Assert.Equal("pending-retry", cleanup.Status);
        Assert.Equal(Assert.Single(session.Fake.PendingCleanup), Assert.Single(cleanup.Units));
        Assert.Equal(["done"], stdout.All);
    }

    [Fact]
    public async Task FinishedWithoutACleanupSignalHasNoCleanupReport()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper { Protocol = 2 });

        var backup = await Bounded(session.Helper.StartBackupAsync(session.Request(), TestContext.Current.CancellationToken));
        var result = await Bounded(backup.Completion);

        Assert.Equal(0, result.ExitCode);
        Assert.Null(result.Cleanup);
    }

    [Fact]
    public async Task LargeOutputWrittenBeforeTheReplyIsAllDelivered()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var session = await Session.StartAsync(new FakeSnapshotHelper
        {
            Timing = FinishTiming.BeforeReply,
            StdoutLines = LargeOutput("status"),
            StderrLines = LargeOutput("warning"),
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

    private static string[] LargeOutput(string label) =>
        Enumerable.Range(0, 1024 * 1024 / FillerLineBytes).Select(index => $"{label} {index:D6} {new string('x', FillerLineBytes)}").ToArray();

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

    private sealed class DiagnosticFolder : IDisposable
    {
        public string Path { get; } = Directory.CreateTempSubdirectory("futo-diagnostics-").FullName;

        public void Dispose() => Directory.Delete(Path);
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
