using System.Net.Sockets;
using System.Text;
using System.Text.Json;

using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class ControlTests
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task EndOfInputReachesTheHandlerWithoutLosingTheResult()
    {
        await using var fixture = new ControlFixture();
        await fixture.StartAsync(async (_, terminal) =>
            await terminal.ReadAsync(InputKind.Line, "Continue? ") is null ? 4 : 0);
        var terminal = new CommandTerminal(fixture.Capture.Output, fixture.Capture.Error, true, false,
            _ => Task.FromResult<string?>(null), Cancellation);
        Assert.Equal(4, await fixture.Client.TryExecuteAsync(["status"], terminal));
        Assert.Empty(terminal.Output.ToString()!);
        Assert.Equal("Continue? ", terminal.Error.ToString());
    }

    [Fact]
    public async Task RuntimeDirectorySymlinkIsNeverFollowedOrModified()
    {
        await using var fixture = new ControlFixture();
        var target = Directory.CreateDirectory(fixture.Profile.CacheDirectory);
        var mode = File.GetUnixFileMode(target.FullName);
        Directory.CreateSymbolicLink(fixture.Profile.RuntimeDirectory, target.FullName);
        Assert.Throws<UnauthorizedAccessException>(() => ServicePaths.PrepareSocket(fixture.PathName));
        Assert.Equal(mode, File.GetUnixFileMode(target.FullName));
        Assert.Empty(target.EnumerateFileSystemInfos());
    }

    [Fact]
    public async Task SynchronousListingReachesTheClientBeforeItsExitStatus()
    {
        await using var fixture = new ControlFixture();
        var lines = Enumerable.Range(0, 8192).Select(i => FormattableString.Invariant($"file-{i}")).ToArray();
        await fixture.StartAsync((_, terminal) =>
        {
            foreach (var line in lines) terminal.Output.WriteLine(line);
            return Task.FromResult(7);
        });
        Assert.Equal(7, await fixture.Client.TryExecuteAsync(["ls", "latest"], fixture.Terminal));
        Assert.Equal(string.Join('\n', lines) + "\n", fixture.Capture.Output.ToString());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task BulkReplyLargerThanTheQueueReachesTheClientInOrder(bool json)
    {
        await using var fixture = new ControlFixture();
        var prefix = new string('x', 1024);
        var lines = Enumerable.Range(0, 3072).Select(i => FormattableString.Invariant($"{prefix}-{i}")).ToArray();
        await fixture.StartAsync((_, terminal) => new OperationOutput(terminal, json).Lines(lines).SendAsync());
        Assert.Equal(0, await fixture.Client.TryExecuteAsync(["ls", "latest"], fixture.Terminal));
        var expected = json ? JsonRenderer.Serialize(lines, CliJsonContext.Default.Lines) : string.Join('\n', lines);
        Assert.Equal(expected + "\n", fixture.Capture.Output.ToString());
    }

    [Fact]
    public async Task DisconnectedWaitersLeaveRoomForStatusAndCancelWhileTheRunContinues()
    {
        await using var fixture = new ControlFixture();
        var job = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var detached = new SemaphoreSlim(0);
        await fixture.StartAsync(async (command, terminal) =>
        {
            if (command.Verb == Verbs.Status) return job.Task.IsCompleted ? 1 : 0;
            if (command.Verb == Verbs.Cancel) return job.TrySetResult() ? 0 : 1;
            using var registration = terminal.Disconnected.Register(() => detached.Release());
            terminal.Output.Write("running");
            await job.Task;
            return 0;
        });
        try
        {
            for (var i = 0; i < 40; i++)
            {
                using var socket = await fixture.ConnectAsync();
                using var stream = new NetworkStream(socket);
                var wire = new ControlProtocol(stream);
                var json = ControlJsonContext.Default;
                await wire.ReadAsync(json.Greeting, Cancellation);
                await wire.WriteAsync(new HostRequest(1, ["run"], false, false), json.HostRequest, Cancellation);
                Assert.Equal(new HostEvent(ControlProtocol.Output, "running"), await wire.ReadAsync(json.HostEvent, Cancellation));
                socket.Dispose();
                await detached.WaitAsync(Cancellation);
            }

            Assert.Equal(0, await fixture.Client.TryExecuteAsync(["status"], fixture.Terminal));
            Assert.Equal(0, await fixture.Client.TryExecuteAsync(["cancel"], fixture.Terminal));
            Assert.True(job.Task.IsCompleted);
        }
        finally
        {
            job.TrySetResult();
        }
    }

    [Fact]
    public async Task SlowReaderLosesOnlyItsOwnConnection()
    {
        await using var fixture = new ControlFixture();
        var lost = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await fixture.StartAsync(async (command, terminal) =>
        {
            if (command.Verb == Verbs.Doctor) return 7;
            var text = new string('a', 8192);
            for (var i = 0; i < 1024 && !terminal.Disconnected.IsCancellationRequested; i++) terminal.Error.Write(text);
            using var registration = terminal.Disconnected.Register(() => lost.TrySetResult());
            await lost.Task;
            return 0;
        });
        using var socket = await fixture.ConnectAsync();
        using var stream = new NetworkStream(socket);
        var wire = new ControlProtocol(stream);
        await wire.ReadAsync(ControlJsonContext.Default.Greeting, Cancellation);
        await wire.WriteAsync(new HostRequest(1, ["status"], false, false), ControlJsonContext.Default.HostRequest, Cancellation);
        await lost.Task.WaitAsync(Cancellation);
        Assert.Equal(7, await fixture.Client.TryExecuteAsync(["doctor"], fixture.Terminal));
    }

    [Fact]
    public async Task BlockedBulkReplyYieldsToOtherClientsUntilItsSendTimeout()
    {
        await using var fixture = new ControlFixture();
        var blocked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var lost = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        await fixture.StartAsync(async (command, terminal) =>
        {
            if (command.Verb == Verbs.Doctor) return 7;
            var line = new string('a', 8191);
            try
            {
                for (var i = 0; i < 1024; i++)
                {
                    var next = terminal.Output.WriteLineAsync(line);
                    if (!next.IsCompleted) blocked.TrySetResult();
                    await next;
                }
            }
            finally
            {
                lost.TrySetResult(terminal.Disconnected.IsCancellationRequested);
            }

            return 0;
        });
        using var socket = await fixture.ConnectAsync();
        using var stream = new NetworkStream(socket);
        var wire = new ControlProtocol(stream);
        await wire.ReadAsync(ControlJsonContext.Default.Greeting, Cancellation);
        await wire.WriteAsync(new HostRequest(1, ["ls", "latest"], false, false), ControlJsonContext.Default.HostRequest, Cancellation);
        await blocked.Task.WaitAsync(Cancellation);
        Assert.Equal(7, await fixture.Client.TryExecuteAsync(["doctor"], fixture.Terminal));
        Assert.False(lost.Task.IsCompleted);
        while (!lost.Task.IsCompleted)
        {
            Cancellation.ThrowIfCancellationRequested();
            fixture.Clock.Advance(10);
            await Task.Yield();
        }
        Assert.True(await lost.Task);
    }

    [Fact]
    public async Task IdleHandshakeExpiresWithoutDispatch()
    {
        await using var fixture = new ControlFixture();
        var dispatched = false;
        await fixture.StartAsync((_, _) =>
        {
            dispatched = true;
            return Task.FromResult(1);
        });
        using var socket = await fixture.ConnectAsync();
        using var stream = new NetworkStream(socket);
        using var reader = new StreamReader(stream);
        Assert.NotNull(await reader.ReadLineAsync(Cancellation));
        fixture.Clock.Advance(10);
        Assert.Null(await reader.ReadLineAsync(Cancellation));
        Assert.False(dispatched);
    }

    [Fact]
    public async Task LongOutputPreservesSurrogatePairsAndNewlines()
    {
        await using var fixture = new ControlFixture();
        var data = new string('x', 8191) + "𐐀\n" + new string('漢', 30000);
        await fixture.StartAsync((_, terminal) =>
        {
            terminal.Output.Write(data);
            return Task.FromResult(0);
        });
        Assert.Equal(0, await fixture.Client.TryExecuteAsync(["status"], fixture.Terminal));
        Assert.Equal(data, fixture.Capture.Output.ToString());
    }

    [Fact]
    public async Task DisconnectDuringHiddenInputUnblocksTheHandler()
    {
        await using var fixture = new ControlFixture();
        var ended = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await fixture.StartAsync(async (_, terminal) =>
        {
            try
            {
                await terminal.ReadAsync(InputKind.Hidden, "Key? ");
            }
            catch (OperationCanceledException) when (terminal.Disconnected.IsCancellationRequested)
            {
                ended.SetResult();
            }

            return 9;
        });
        using var socket = await fixture.ConnectAsync();
        using var stream = new NetworkStream(socket);
        var wire = new ControlProtocol(stream);
        var json = ControlJsonContext.Default;
        await wire.ReadAsync(json.Greeting, Cancellation);
        await wire.WriteAsync(new HostRequest(1, ["status"], true, false), json.HostRequest, Cancellation);
        Assert.Equal(new HostEvent(ControlProtocol.Error, "Key? "), await wire.ReadAsync(json.HostEvent, Cancellation));
        Assert.Equal(new HostEvent(ControlProtocol.Hidden), await wire.ReadAsync(json.HostEvent, Cancellation));
        socket.Dispose();
        await ended.Task.WaitAsync(Cancellation);
    }

    [Fact]
    public async Task PrivateSocketStreamsEventsAndTerminalInputBeforeExit()
    {
        await using var fixture = new ControlFixture();
        await fixture.StartAsync(async (command, terminal) =>
        {
            Assert.Equal(["one", "two"], command.Flags[Verbs.Backup]);
            var name = await terminal.ReadAsync(InputKind.Line, "Name? ");
            var hidden = await terminal.ReadAsync(InputKind.Hidden, "Key? ");
            Assert.Equal("secret", hidden);
            terminal.Output.WriteLine(name);
            terminal.Error.WriteLine("done");
            return ExitCode.Warnings;
        });
        Assert.Equal(CliConstants.PrivateDirectoryMode, File.GetUnixFileMode(fixture.Profile.RuntimeDirectory));
        Assert.Equal(CliConstants.PrivateFileMode, File.GetUnixFileMode(fixture.PathName));
        var output = fixture.Capture.Output;
        var error = fixture.Capture.Error;
        var terminal = new CommandTerminal(output, error, true, false, kind =>
        {
            Assert.Empty(output.ToString()!);
            Assert.Equal(kind == InputKind.Hidden ? "Name? Key? " : "Name? ", error.ToString());
            return Task.FromResult<string?>(kind == InputKind.Hidden ? "secret" : "Zoë\n☀");
        }, Cancellation);
        Assert.Equal(8, await fixture.Client.TryExecuteAsync(["status", "-b", "one", "--backup=two"], terminal));
        Assert.Equal("Zoë\n☀\n", output.ToString());
        Assert.Equal("Name? Key? done\n", error.ToString());
    }

    [Theory]
    [InlineData("--json")]
    [InlineData("--non-interactive")]
    public async Task NoInteractiveReadsInBatchModeAndOnlyExplicitStandardInput(string option)
    {
        await using var fixture = new ControlFixture();
        await fixture.StartAsync(async (command, terminal) =>
        {
            Assert.False(terminal.Interactive);
            await Assert.ThrowsAsync<InvalidOperationException>(() => terminal.ReadAsync(InputKind.Hidden, "Key? "));
            Assert.Equal("secret", await terminal.ReadAsync(InputKind.StandardInput));
            terminal.Output.WriteLine("{}");
            return ExitCode.Done;
        });
        var terminal = new CommandTerminal(fixture.Capture.Output, fixture.Capture.Error, true, true,
            kind => Task.FromResult<string?>(kind == InputKind.StandardInput ? "secret" : null), Cancellation);
        Assert.Equal(0, await fixture.Client.TryExecuteAsync(["status", option], terminal));
        Assert.Equal("{}\n", terminal.Output.ToString());
        Assert.Empty(terminal.Error.ToString()!);
    }

    [Fact]
    public async Task ServerRefusesUnprivilegedPeerBeforeGreeting()
    {
        await using var fixture = new ControlFixture();
        var server = new ControlServer(fixture.PathName, "1", _ => 1000, fixture.Clock);
        await fixture.StartAsync((_, _) => throw new InvalidOperationException(), server);
        using var socket = await fixture.ConnectAsync();
        Assert.Equal(0, await socket.ReceiveAsync(new byte[1], Cancellation));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ClientRejectsImpostorOrIncompatibleHelloWithoutSendingArgumentsOrFallingBack(bool impostor)
    {
        await using var fixture = new ControlFixture();
        Directory.CreateDirectory(fixture.Profile.RuntimeDirectory, CliConstants.PrivateDirectoryMode);
        using var listener = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        listener.Bind(new UnixDomainSocketEndPoint(fixture.PathName));
        listener.Listen();
        var client = new ControlClient(fixture.PathName, _ => impostor ? 1000u : 0, fixture.Clock);
        var connector = new HostConnector(client, () => throw new InvalidOperationException(), fixture.Clock);
        string[] args = ["status", "--json", "-b", "sensitive"];
        var execution = connector.ExecuteAsync(args, CommandLine.Parse(args), fixture.Terminal, () => throw new InvalidOperationException());
        using var socket = await listener.AcceptAsync(Cancellation);
        if (impostor)
        {
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => execution);
        }
        else
        {
            await socket.SendAsync("{\"hello\":{\"protocol\":2,\"version\":\"1\"}}\n"u8.ToArray(), Cancellation);
            Assert.Equal(5, await execution);
            Assert.Contains("restarts when idle", fixture.Capture.Output.ToString(), StringComparison.Ordinal);
        }
        Assert.Equal(0, await socket.ReceiveAsync(new byte[1], Cancellation));
    }

    [Theory]
    [InlineData("{\"arguments\":[\"status\"],\"protocol\":2,\"interactive\":false,\"standardInput\":false}")]
    [InlineData("{\"arguments\":[\"daemon\"],\"protocol\":1,\"interactive\":false,\"standardInput\":false}")]
    [InlineData("{\"arguments\":[\"future\"],\"protocol\":1,\"interactive\":false,\"standardInput\":false}")]
    public async Task UnknownOrRecursiveRequestsAreRejected(string payload)
    {
        await using var fixture = new ControlFixture();
        var dispatched = false;
        await fixture.StartAsync((_, _) =>
        {
            dispatched = true;
            return Task.FromResult(0);
        });
        using var socket = await fixture.ConnectAsync();
        using var stream = new NetworkStream(socket);
        using var reader = new StreamReader(stream);
        Assert.Equal("{\"hello\":{\"protocol\":1,\"version\":\"1.2.3\"}}", await reader.ReadLineAsync(Cancellation));
        await stream.WriteAsync(Encoding.UTF8.GetBytes(payload + "\n"), Cancellation);
        Assert.Equal("{\"kind\":\"incompatible\"}", await reader.ReadLineAsync(Cancellation));
        Assert.Null(await reader.ReadLineAsync(Cancellation));
        Assert.False(dispatched);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MalformedOrOversizedRequestDoesNotBlockNextClient(bool oversized)
    {
        await using var fixture = new ControlFixture();
        var calls = 0;
        await fixture.StartAsync((_, _) => Task.FromResult(Interlocked.Increment(ref calls)));
        using var socket = await fixture.ConnectAsync();
        using var stream = new NetworkStream(socket);
        using var reader = new StreamReader(stream);
        Assert.NotNull(await reader.ReadLineAsync(Cancellation));
        var payload = oversized ? new byte[ControlProtocol.ByteLimit + 1] : "{secret\n"u8.ToArray();
        await stream.WriteAsync(payload, Cancellation);
        Assert.Null(await reader.ReadLineAsync(Cancellation));
        Assert.Equal(1, await fixture.Client.TryExecuteAsync(["status"], fixture.Terminal));
    }

    [Fact]
    public async Task CancellingBeforeDispatchDoesNotPromiseThatARestoreStarted()
    {
        await using var fixture = new ControlFixture();
        var received = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var disconnected = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        await fixture.StartAsync(async (_, terminal) =>
        {
            using var registration = terminal.Disconnected.Register(() => disconnected.TrySetResult(ExitCode.Busy));
            received.SetResult();
            return await disconnected.Task.WaitAsync(Cancellation);
        });
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var client = fixture.Client.TryExecuteAsync(["restore", "latest", "--target", "/restore", "--json"],
            CommandTerminal.OutputOnly(fixture.Capture, cancel.Token));
        await received.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
        await cancel.CancelAsync();

        Assert.Equal(ExitCode.Cancelled, await client.WaitAsync(TimeSpan.FromSeconds(5), Cancellation));
        await disconnected.Task.WaitAsync(TimeSpan.FromSeconds(5), Cancellation);
        var reply = JsonSerializer.Deserialize(fixture.Capture.Output.ToString()!, CliJsonContext.Default.ErrorDocument);
        Assert.Equal("cancelled", reply!.Error.Code);
        Assert.Equal("Stopped waiting. The job may still be running. Use status to check.", reply.Error.Message);
        Assert.Empty(fixture.Capture.Error.ToString()!);
    }

    [Fact]
    public async Task DisconnectDetachesJobAndDoesNotBlockOtherClients()
    {
        await using var fixture = new ControlFixture();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var detached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await fixture.StartAsync(async (command, terminal) =>
        {
            if (command.Verb == Verbs.Doctor) return 7;
            using var registration = terminal.Disconnected.Register(() => detached.TrySetResult());
            started.SetResult();
            await release.Task;
            terminal.Output.WriteLine("complete");
            finished.SetResult();
            return 0;
        });
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var run = fixture.Client.TryExecuteAsync(["status"], CommandTerminal.OutputOnly(fixture.Capture, cancel.Token));
        try
        {
            await started.Task.WaitAsync(Cancellation);
            await cancel.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
            await detached.Task.WaitAsync(Cancellation);
            Assert.False(finished.Task.IsCompleted);
            Assert.Equal(7, await fixture.Client.TryExecuteAsync(["doctor"], fixture.Terminal));
        }
        finally
        {
            release.TrySetResult();
        }
        await finished.Task.WaitAsync(Cancellation);
    }

    [Fact]
    public async Task HandlerExceptionNeverEchoesPrivateDataOrReplaysLocally()
    {
        await using var fixture = new ControlFixture();
        await fixture.StartAsync((_, _) => throw new InvalidOperationException("secret"));
        var connector = new HostConnector(fixture.Client, () => throw new InvalidOperationException(), fixture.Clock);
        await Assert.ThrowsAsync<InvalidDataException>(() => connector.ExecuteAsync(["status"], CommandLine.Parse(["status"]),
            fixture.Terminal, () => throw new InvalidOperationException()));
        Assert.Empty(fixture.Capture.Output.ToString()!);
        Assert.Empty(fixture.Capture.Error.ToString()!);
    }

    [Fact]
    public async Task StaleSocketIsReplacedButOtherFilesAndSymlinksArePreserved()
    {
        await using var fixture = new ControlFixture();
        Directory.CreateDirectory(fixture.Profile.RuntimeDirectory);
        var file = fixture.PathName;
        File.WriteAllText(file, "keep");
        Assert.Throws<UnauthorizedAccessException>(() => ServicePaths.PrepareSocket(file));
        Assert.Equal("keep", File.ReadAllText(file));
        File.Move(file, file + ".old");
        File.CreateSymbolicLink(file, file + ".old");
        Assert.Throws<UnauthorizedAccessException>(() => ServicePaths.PrepareSocket(file));
        File.Delete(file);
        using var stale = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        stale.Bind(new UnixDomainSocketEndPoint(file + ".stale"));
        File.Move(file + ".stale", file);
        await fixture.StartAsync((_, _) => Task.FromResult(0));
        Assert.Equal(0, await fixture.Client.TryExecuteAsync(["doctor"], fixture.Terminal));
    }
}
