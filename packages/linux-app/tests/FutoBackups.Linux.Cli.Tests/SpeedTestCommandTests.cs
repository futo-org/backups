using System.Net.Sockets;
using System.Text.Json;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Cli.Tests;

public sealed partial class OperationCommandTests
{
    private const string WaitingLine = """{"type":"waiting","direction":"upload","position":2,"estimatedWaitSeconds":12}""";
    private const string RunningLine = """{"type":"running","direction":"upload","connections":8}""";

    private static readonly SpeedTestResult Speeds = new(
        Guid.Parse("0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f"),
        new DateTimeOffset(2026, 12, 20, 9, 30, 0, TimeSpan.Zero),
        SpeedTestTrigger.Manual,
        8,
        new SpeedTestMeasurement(10_000_000_000, [new(1, 7_400_000), new(8, 412_000_000)], 23.4, 1.4, 85.2),
        new SpeedTestMeasurement(1_000_000_000, [new(8, 971_000_000, Capped: true)]),
        "connection-1",
        """{"id":"0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f","somethingNew":true}""");

    private void AllowSpeedTests(bool allowed = true) =>
        accountInfo = new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1", new Dictionary<string, bool> { [AuthInfo.SpeedTest] = allowed });

    private void MeasureSpeeds() => engine.TestSpeed = (onEvent, _) =>
    {
        onEvent(new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 3, 24));
        onEvent(new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 2, 14));
        onEvent(new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 2, 12) { Line = WaitingLine });
        onEvent(new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 398_000_000, 5000, 20_000) { Line = RunningLine });
        onEvent(new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 94_000_000, 5250, 20_000) { Line = RunningLine });
        onEvent(new SpeedTestEvent.Measured(SpeedTestDirection.Upload, new SpeedTestStage(8, 412_000_000), 10_000_000_000));
        onEvent(new SpeedTestEvent.Running(SpeedTestDirection.Download, 8, 971_000_000, 0, 20_000));
        onEvent(new SpeedTestEvent.Measured(SpeedTestDirection.Download, new SpeedTestStage(8, 971_000_000, Capped: true), 1_000_000_000));
        return Task.FromResult(Speeds);
    };

    [Fact]
    public async Task ASpeedTestPrintsEachStepOnceAndThenATableWithTheCurrentSetting()
    {
        AllowSpeedTests();
        MeasureSpeeds();

        var reply = await RunAsync(["speed-test"]);

        Assert.Equal(0, reply.Exit);
        Assert.Equal(
            $"""
            {Text.SpeedTestHint}
            Waiting to test your upload speed
            You are number 3 in line. The wait is about 25 seconds.
            You are number 2 in line. The wait is about 15 seconds.
            Testing your upload speed
            412 Mbps with 8 connections
            Testing your download speed
            1+ Gbps with 8 connections

            """.ReplaceLineEndings("\n"),
            reply.Error);
        Assert.Equal(
            $"""
            Upload       412 Mbps
            Download     1+ Gbps
            Latency 23 ms, jitter 1.4 ms
            Latency 85 ms while uploading

            Connections  Upload    Download
            1            7.4 Mbps  Not measured
            8            412 Mbps  1+ Gbps       Your setting

            {Text.SpeedTestRealBackups}

            """.ReplaceLineEndings("\n"),
            reply.Output);
        Assert.Equal(SpeedTestTrigger.Manual, Assert.Single(engine.SpeedTests).Trigger);
    }

    [Fact]
    public async Task AnInteractiveSpeedTestRewritesOneLiveLineAndLeavesNoneBehind()
    {
        AllowSpeedTests();
        MeasureSpeeds();

        var reply = await RunAsync(["speed-test"], terminal => terminal.Interactive = true);

        Assert.Equal(0, reply.Exit);
        Assert.Contains("\r398 Mbps with 8 connections\r94 Mbps with 8 connections \r", reply.Error, StringComparison.Ordinal);
        Assert.EndsWith(string.Concat("\r971 Mbps with 8 connections\r", new string(' ', "971 Mbps with 8 connections".Length), "\r"), reply.Error, StringComparison.Ordinal);
        Assert.DoesNotContain("412 Mbps", reply.Error, StringComparison.Ordinal);
        Assert.DoesNotContain('\r', reply.Output);
    }

    [Fact]
    public async Task AJsonSpeedTestPassesTheProgressAndTheSavedResultThroughUnchanged()
    {
        AllowSpeedTests();
        engine.TestSpeed = (onEvent, _) =>
        {
            onEvent(new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 2, 12) { Line = WaitingLine });
            onEvent(new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 398_000_000, 5000, 20_000) { Line = RunningLine });
            return Task.FromResult(Speeds);
        };

        var reply = await RunAsync(["speed-test", "--json"], terminal => terminal.Interactive = true);

        Assert.Equal(0, reply.Exit);
        Assert.Empty(reply.Error);
        Assert.Equal([WaitingLine, RunningLine, $$"""{"result":{{Speeds.Json}}}"""], reply.Output.Split('\n', StringSplitOptions.RemoveEmptyEntries));
    }

    [Theory]
    [InlineData(SpeedTestFailure.AlreadyQueued, 5, "already-queued")]
    [InlineData(SpeedTestFailure.Cooldown, 5, "cooldown")]
    [InlineData(SpeedTestFailure.QueueFull, 5, "queue-full")]
    [InlineData(SpeedTestFailure.BackupStarted, 5, "backup-started")]
    [InlineData(SpeedTestFailure.RestoreStarted, 5, "restore-started")]
    [InlineData(SpeedTestFailure.Unavailable, 1, "unavailable")]
    [InlineData(SpeedTestFailure.Network, 1, "network")]
    [InlineData(SpeedTestFailure.UpdateNeeded, 1, "update-needed")]
    [InlineData(SpeedTestFailure.Stopped, 1, "stopped")]
    public async Task AFailedSpeedTestSaysWhyWithACodeForScripts(SpeedTestFailure failure, int exit, string code)
    {
        AllowSpeedTests();
        engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(failure));

        var json = await RunAsync(["speed-test", "--json"]);
        var human = await RunAsync(["speed-test"]);

        Assert.Equal(exit, json.Exit);
        Assert.Equal(exit, human.Exit);
        var error = Assert.Single(json.Documents).GetProperty("error");
        Assert.Equal(code, error.GetProperty("code").GetString());
        Assert.Equal(SpeedTestText.Failure(failure), error.GetProperty("message").GetString());
        Assert.EndsWith($"{Text.SpeedTestHint}\n{SpeedTestText.Failure(failure)}\n", human.Error, StringComparison.Ordinal);
        Assert.Empty(human.Output);
    }

    [Fact]
    public async Task AnAccountWithoutTheFeatureIsToldBeforeAnythingRuns()
    {
        AllowSpeedTests(false);

        var reply = await RunAsync(["speed-test", "--json"]);

        Assert.Equal(1, reply.Exit);
        Assert.Equal("not-allowed", Assert.Single(reply.Documents).GetProperty("error").GetProperty("code").GetString());
        Assert.Empty(engine.SpeedTests);
    }

    [Fact]
    public async Task ATimeoutIsNotReportedAsACancelledCommand()
    {
        AllowSpeedTests();
        engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new TaskCanceledException("The request timed out.", new TimeoutException()));

        var reply = await RunAsync(["speed-test"]);

        Assert.Equal(1, reply.Exit);
        Assert.DoesNotContain(Text.CliCancelled, reply.Error, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ASpeedTestNeedsASignedInAccount()
    {
        profile.OpenSecrets().Delete(SecretKey.AccessToken);

        var reply = await RunAsync(["speed-test", "--json"]);

        Assert.Equal(3, reply.Exit);
        Assert.Equal("not-set-up", Assert.Single(reply.Documents).GetProperty("error").GetProperty("code").GetString());
        Assert.Empty(engine.SpeedTests);
    }

    [Fact]
    public async Task CancellingTheCommandCancelsTheSpeedTestAndClearsItsLine()
    {
        AllowSpeedTests();
        var stopped = false;
        engine.TestSpeed = async (onEvent, cancellation) =>
        {
            onEvent(new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 94_000_000, 5000, 20_000));
            using var registration = cancellation.Register(() => stopped = true);
            await cancel.CancelAsync();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellation);
            return Speeds;
        };

        var reply = await RunAsync(["speed-test"], terminal => terminal.Interactive = true);

        Assert.Equal(9, reply.Exit);
        Assert.True(stopped);
        Assert.EndsWith($"\r{Text.CliCancelled}\n", reply.Error, StringComparison.Ordinal);
        Assert.Empty(reply.Output);
    }

    [Theory]
    [InlineData(new string[0], SpeedTestImageTheme.Dark)]
    [InlineData(new[] { "--theme", "dark" }, SpeedTestImageTheme.Dark)]
    [InlineData(new[] { "--theme", "light" }, SpeedTestImageTheme.Light)]
    public async Task TheImageIsSavedInTheChosenColoursWhereItsOwnerCanReadIt(string[] theme, SpeedTestImageTheme drawn)
    {
        AllowSpeedTests();
        MeasureSpeeds();
        var folder = root.CreateSubdirectory("images").FullName;
        var path = Path.Combine(folder, "speed.png");
        await File.WriteAllTextAsync(path, "an older and longer image", TestContext.Current.CancellationToken);

        var reply = await RunAsync(["speed-test", "--image", path, .. theme]);

        Assert.Equal(0, reply.Exit);
        Assert.Equal([(byte)drawn], await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken));
        Assert.Equal([path], Directory.GetFiles(folder));
        Assert.True(File.GetUnixFileMode(path).HasFlag(UnixFileMode.UserRead | UnixFileMode.GroupRead | UnixFileMode.OtherRead));
        Assert.EndsWith($"Saved the image to {path}.\n", reply.Output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnImageThatCannotBeDrawnStillLeavesTheResult()
    {
        AllowSpeedTests();
        MeasureSpeeds();
        engine.DrawSpeedTest = _ => Task.FromException<byte[]>(new IOException("no fonts"));
        var path = Path.Combine(root.FullName, "speed.png");

        var reply = await RunAsync(["speed-test", "--json", "--image", path]);

        Assert.Equal(1, reply.Exit);
        Assert.True(reply.Documents[^2].TryGetProperty("result", out _));
        Assert.Equal(Text.SpeedTestImageFailed, reply.Documents[^1].GetProperty("error").GetProperty("message").GetString());
        Assert.False(File.Exists(path));
    }

    [Fact]
    public async Task CancellingWhileTheImageIsDrawnKeepsTheFileThatWasThere()
    {
        AllowSpeedTests();
        MeasureSpeeds();
        var folder = root.CreateSubdirectory("images").FullName;
        var path = Path.Combine(folder, "speed.png");
        await File.WriteAllTextAsync(path, "before", TestContext.Current.CancellationToken);
        engine.DrawSpeedTest = async _ =>
        {
            await cancel.CancelAsync();
            return [1];
        };

        var reply = await RunAsync(["speed-test", "--image", path]);

        Assert.Equal(9, reply.Exit);
        Assert.Equal("before", await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken));
        Assert.Equal([path], Directory.GetFiles(folder));
    }

    [Fact]
    public async Task ASocketThatAppearsDuringTheTestIsNotReplaced()
    {
        AllowSpeedTests();
        MeasureSpeeds();
        var path = Path.Combine(root.FullName, "socket");
        using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        engine.DrawSpeedTest = _ =>
        {
            socket.Bind(new UnixDomainSocketEndPoint(path));
            return Task.FromResult<byte[]>([1]);
        };

        var reply = await RunAsync(["speed-test", "--image", path]);

        Assert.Equal(2, reply.Exit);
        Assert.Equal(0, new FileInfo(path).Length);
    }

    [Theory]
    [InlineData("")]
    [InlineData("missing/speed.png")]
    [InlineData("socket")]
    [InlineData("link")]
    public async Task AnImagePathThatCannotWorkIsRefusedBeforeTheTest(string relative)
    {
        AllowSpeedTests();
        using var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        socket.Bind(new UnixDomainSocketEndPoint(Path.Combine(root.FullName, "socket")));
        File.CreateSymbolicLink(Path.Combine(root.FullName, "link"), "/dev/null");

        var reply = await RunAsync(["speed-test", "--image", Path.Combine(root.FullName, relative)]);

        Assert.Equal(2, reply.Exit);
        Assert.Equal(Text.CliSpeedTestImageFolder + "\n", reply.Error);
        Assert.Empty(engine.SpeedTests);
    }

    [Fact]
    public async Task TheServiceTestsForTheWholeMachineAndStopsWhenTheCommandIsInterrupted()
    {
        AllowSpeedTests();
        AddBatchTargets();
        var started = Signal();
        engine.TestSpeed = async (_, cancellation) =>
        {
            started.SetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellation);
            return Speeds;
        };

        await OnDispatcherAsync(async service =>
        {
            var testing = SendAsync(service, cancel.Token, "speed-test", "--json");
            await started.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
            Assert.False(service.IsIdle);
            await cancel.CancelAsync();
            Assert.Equal(9, (await testing.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);
            Assert.True(service.IsIdle);

            MeasureSpeeds();
            Assert.Equal(0, (await SendAsync(service, "speed-test", "--json")).Exit);
        });
    }

    [Fact]
    public async Task TheServiceRefusesASpeedTestWhileAnyBackupRuns()
    {
        AllowSpeedTests();
        AddBatchTargets();
        var started = Signal();
        var release = Signal();
        engine.Backup = async token =>
        {
            started.TrySetResult();
            await release.Task.WaitAsync(token);
            return new RunRecord { Status = BackupStatus.Complete, StartedAt = now, FinishedAt = now.AddMinutes(1) };
        };

        await OnDispatcherAsync(async service =>
        {
            foreach (var (name, reason) in new[] { ("archive", Text.ErrorBackupRunning), ("work", Text.ErrorOperationRunning) })
            {
                var backup = SendAsync(service, "run", "-b", name);
                await started.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
                var refused = await SendAsync(service, "speed-test", "--json");
                release.SetResult();
                Assert.Equal(0, (await backup.WaitAsync(TimeSpan.FromSeconds(5), Cancellation)).Exit);

                Assert.Equal(5, refused.Exit);
                var error = Assert.Single(refused.Documents).GetProperty("error");
                Assert.Equal("busy", error.GetProperty("code").GetString());
                Assert.Equal(reason, error.GetProperty("message").GetString());
                (started, release) = (Signal(), Signal());
            }
        });
        Assert.Empty(engine.SpeedTests);
    }
}
