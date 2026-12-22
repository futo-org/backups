using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class DaemonTests
{
    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task CliRoutesToTheRunningHostAndKeepsHelpAndVersionLocal()
    {
        await using var fixture = new ControlFixture();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var host = new FakeHost
        {
            Handle = (command, terminal) =>
            {
                Assert.True(command.Has(Verbs.Check));
                terminal.Output.WriteLine("remote");
                return Task.FromResult(8);
            },
        };
        var connector = new HostConnector(fixture.Client, () => ServicePaths.TryAcquire(fixture.Profile), fixture.Clock);
        var runtime = new ServiceRuntime(connector, host.CreateDaemon(fixture), (_, _) => Task.FromResult(3));
        var app = new CliApp(fixture.Capture, () => 0, "1.2.3", runtime.RunAsync);
        Assert.Equal(3, await app.RunAsync(["status"], Cancellation));
        var run = app.RunAsync(["daemon"], stop.Token);
        await host.Ready.Task.WaitAsync(Cancellation);
        Assert.Equal(8, await app.RunAsync(["status", "--check"], Cancellation));
        Assert.Equal("remote\n", fixture.Capture.Output.ToString());
        Assert.Equal(0, await app.RunAsync(["version"], Cancellation));
        Assert.Equal(0, await app.RunAsync(["--help"], Cancellation));
        Assert.Contains("daemon", fixture.Capture.Output.ToString(), StringComparison.Ordinal);
        await stop.CancelAsync();
        Assert.Equal(0, await run);
    }

    [Fact]
    public async Task SetupReleasesTheLockBeforeStartingTheServiceAndDispatchingTheFirstRun()
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => ProfileLock.TryAcquire(fixture.Profile), fixture.Clock);
        var daemon = new FakeHost().CreateDaemon(fixture);
        var startCount = 0;
        var runtime = new ServiceRuntime(connector, daemon, (command, terminal) =>
        {
            Assert.Equal("setup", command.Verb);
            Assert.Null(ProfileLock.TryAcquire(fixture.Profile));
            terminal.Setup = new(true, true, "work");
            return Task.FromResult(0);
        }, async (file, arguments, _) =>
        {
            startCount++;
            Assert.Equal("/usr/bin/systemctl", file);
            Assert.Equal(["enable", "--now", "futo-backups.service"], arguments);
            using var guard = ProfileLock.TryAcquire(fixture.Profile);
            Assert.NotNull(guard);
            await fixture.StartAsync((command, terminal) =>
            {
                Assert.Equal("run", command.Verb);
                Assert.Equal("work", command.Value(Verbs.Backup));
                Assert.True(command.Json);
                terminal.Output.WriteLine("""{"result":"ran"}""");
                return Task.FromResult(8);
            });
            return new ProcessResult(0, string.Empty);
        });
        var app = new CliApp(fixture.Capture, () => 0, "1.2.3", runtime.RunAsync);
        Assert.Equal(8, await app.RunAsync(["setup", "--start-service", "--run-now", "--json"], Cancellation));
        Assert.Equal(1, startCount);
        using var json = JsonDocument.Parse(fixture.Capture.Output.ToString()!);
        Assert.Equal("ran", json.RootElement.GetProperty("result").GetString());
    }

    [Theory]
    [InlineData("--save-key-to=key.txt", "--save-key-to", "key.txt")]
    [InlineData("--import-key-file key.txt", "--import-key-file", "key.txt")]
    [InlineData("--import-key-file=-", "--import-key-file", "-")]
    public async Task ServiceSetupResolvesFilesOnTheClientAndReturnsOneResult(string option, string flag, string path)
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => throw new InvalidOperationException(), fixture.Clock);
        var daemon = new FakeHost().CreateDaemon(fixture);
        await fixture.StartAsync((command, terminal) =>
        {
            Assert.Equal(path == "-" ? path : Path.GetFullPath(path), command.Value(flag));
            Assert.Equal(path == "-", terminal.StandardInput);
            terminal.Setup = new(true, true, "work", Backups: ["work", "home"]);
            return Task.FromResult(0);
        });
        var runtime = new ServiceRuntime(connector, daemon, (_, _) => throw new InvalidOperationException());
        var app = new CliApp(fixture.Capture, () => 0, "1.2.3", runtime.RunAsync);
        Assert.Equal(0, await app.RunAsync(["setup", .. option.Split(' '), "--json"], Cancellation));
        using var json = JsonDocument.Parse(fixture.Capture.Output.ToString()!);
        var result = json.RootElement.GetProperty("result");
        Assert.Equal("work", result.GetProperty("backup").GetString());
        Assert.Equal(2, result.GetProperty("backups").GetArrayLength());
    }

    [Theory]
    [InlineData("--image=speed.png", "speed.png")]
    [InlineData("--image speed.png", "speed.png")]
    [InlineData("--image -", "-")]
    public async Task TheServiceSavesASpeedTestImageWhereTheClientRuns(string option, string path)
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => throw new InvalidOperationException(), fixture.Clock);
        await fixture.StartAsync((command, _) =>
        {
            Assert.Equal(Path.GetFullPath(path), command.Value("--image"));
            return Task.FromResult(0);
        });
        var runtime = new ServiceRuntime(connector, new FakeHost().CreateDaemon(fixture), (_, _) => throw new InvalidOperationException());
        var app = new CliApp(fixture.Capture, () => 0, "1.2.3", runtime.RunAsync);

        Assert.Equal(0, await app.RunAsync(["speed-test", .. option.Split(' ')], Cancellation));
    }

    [Fact]
    public async Task TyposAtTheServiceAndRunPromptsDoNotRestartSetupOrChooseTheDefault()
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => ProfileLock.TryAcquire(fixture.Profile), fixture.Clock);
        var commands = new List<string?>();
        var runtime = new ServiceRuntime(connector, new FakeHost().CreateDaemon(fixture), (command, terminal) =>
        {
            commands.Add(command.Verb);
            terminal.Setup = new(true, true, "work");
            return Task.FromResult(0);
        });
        fixture.Capture.Interactive = true;
        foreach (var answer in new[] { "maybe", "N", "later", "no" }) fixture.Capture.Lines.Enqueue(answer);
        var app = new CliApp(fixture.Capture, () => 0, "1.2.3", runtime.RunAsync);

        Assert.Equal(0, await app.RunAsync(["setup"], Cancellation));
        Assert.Equal(["setup"], commands);
        Assert.Empty(fixture.Capture.Lines);
        var prompts = fixture.Capture.Error.ToString()!;
        Assert.Equal(2, prompts.Split(Text.CliEnableServicePrompt, StringSplitOptions.None).Length - 1);
        Assert.Equal(2, prompts.Split(Text.CliFirstRunPrompt, StringSplitOptions.None).Length - 1);
    }

    [Fact]
    public async Task FailedServiceStartDoesNotAnnounceSuccessOrAttemptTheFirstRun()
    {
        await using var fixture = new ControlFixture();
        var connector = new HostConnector(fixture.Client, () => ProfileLock.TryAcquire(fixture.Profile), fixture.Clock);
        var daemon = new FakeHost().CreateDaemon(fixture);
        var commands = new List<string?>();
        var runtime = new ServiceRuntime(connector, daemon, (command, terminal) =>
        {
            commands.Add(command.Verb);
            terminal.Setup = new(true, true, "work");
            return Task.FromResult(0);
        }, (_, _, _) => Task.FromResult<ProcessResult?>(new ProcessResult(1, "failure")));
        var app = new CliApp(fixture.Capture, () => 0, "1.2.3", runtime.RunAsync);
        Assert.Equal(1, await app.RunAsync(["setup", "--start-service", "--run-now", "--json"], Cancellation));
        Assert.Equal(["setup"], commands);
        using var json = JsonDocument.Parse(fixture.Capture.Output.ToString()!);
        Assert.Equal("failed", json.RootElement.GetProperty("error").GetProperty("code").GetString());
    }

    [Fact]
    public async Task WaitsForLockBeforeStartupAndNotifiesOnlyWhenListening()
    {
        await using var fixture = new ControlFixture();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        using var holder = ServicePaths.TryAcquire(fixture.Profile);
        var host = new FakeHost();
        var daemon = host.CreateDaemon(fixture);
        var run = daemon.RunAsync(stop.Token);
        Assert.True(fixture.Clock.HasTimer(2));
        Assert.False(host.Started);
        fixture.Clock.Advance(2);
        await UntilAsync(() => fixture.Clock.HasTimer(2));
        Assert.Equal(1, host.Waiting);
        Assert.False(File.Exists(fixture.PathName));
        holder!.Dispose();
        fixture.Clock.Advance(2);
        await host.Ready.Task.WaitAsync(Cancellation);
        Assert.True(host.Started);
        Assert.Null(ServicePaths.TryAcquire(fixture.Profile));
        Assert.Equal(4, await fixture.Client.TryExecuteAsync(["status"], fixture.Terminal));
        await UntilAsync(() => fixture.Clock.HasTimer(0));
        fixture.Clock.Advance(0);
        Assert.True(await host.NextTickAsync());
        Assert.True(fixture.Clock.HasTimer(60));
        fixture.Clock.Advance(60);
        Assert.True(await host.NextTickAsync());
        host.Wake();
        Assert.True(await host.NextTickAsync());
        Assert.Equal(2, host.Refreshes);
        await stop.CancelAsync();
        Assert.Equal(0, await run);
        Assert.True(host.Interrupted);
        Assert.Equal(["READY=1", "STOPPING=1"], host.Messages);
        Assert.False(File.Exists(fixture.PathName));
        Assert.False(fixture.Clock.HasTimer(60));
        using var free = ServicePaths.TryAcquire(fixture.Profile);
        Assert.NotNull(free);
    }

    [Fact]
    public async Task UpgradeDrainsQueuedAndActiveJobsThenExitsWithoutInterrupting()
    {
        await using var fixture = new ControlFixture();
        var host = new FakeHost { IsIdle = false, Executable = "/app (deleted)" };
        var run = host.CreateDaemon(fixture).RunAsync(Cancellation);
        await host.Ready.Task.WaitAsync(Cancellation);
        host.Wake();
        Assert.False(await host.NextTickAsync());
        Assert.False(run.IsCompleted);
        host.Executable = null;
        host.Wake();
        Assert.False(await host.NextTickAsync());
        Assert.Null(host.Interrupted);
        host.IsIdle = true;
        host.Wake();
        Assert.Equal(75, await run);
        Assert.False(host.Interrupted);
        Assert.False(File.Exists(fixture.PathName));
    }

    [Fact]
    public async Task UpgradeWaitsForOutstandingRequestAndFlushesResult()
    {
        await using var fixture = new ControlFixture();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var host = new FakeHost
        {
            Handle = async (_, terminal) =>
            {
                entered.SetResult();
                await finish.Task;
                terminal.Output.WriteLine("done");
                return 8;
            },
        };
        var run = host.CreateDaemon(fixture).RunAsync(Cancellation);
        await host.Ready.Task.WaitAsync(Cancellation);
        var result = fixture.Client.TryExecuteAsync(["status"], fixture.Terminal);
        await entered.Task.WaitAsync(Cancellation);
        host.Executable = "/app (deleted)";
        host.Wake();
        Assert.False(await host.NextTickAsync());
        Assert.False(run.IsCompleted);
        finish.SetResult();
        Assert.Equal(8, await result);
        Assert.Equal("done\n", fixture.Capture.Output.ToString());
        Assert.Equal(75, await run);
        Assert.False(host.Interrupted);
    }

    [Fact]
    public async Task ShutdownKeepsTheLockUntilADisconnectedCommandFinishes()
    {
        await using var fixture = new ControlFixture();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        using var client = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var disconnected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var host = new FakeHost
        {
            Handle = async (_, terminal) =>
            {
                using var registration = terminal.Disconnected.Register(() => disconnected.TrySetResult());
                entered.SetResult();
                await finish.Task;
                return 0;
            },
        };
        var run = host.CreateDaemon(fixture).RunAsync(stop.Token);
        await host.Ready.Task.WaitAsync(Cancellation);
        var request = fixture.Client.TryExecuteAsync(["run"], CommandTerminal.OutputOnly(fixture.Capture, client.Token));
        try
        {
            await entered.Task.WaitAsync(Cancellation);
            await client.CancelAsync();
            Assert.Equal(9, await request);
            await disconnected.Task.WaitAsync(Cancellation);
            await stop.CancelAsync();
            await UntilAsync(() => run.IsCompleted || fixture.Clock.HasTimer(80));
            Assert.Null(ServicePaths.TryAcquire(fixture.Profile));
            Assert.False(run.IsCompleted);
        }
        finally
        {
            finish.TrySetResult();
        }

        Assert.Equal(0, await run);
        using var held = ServicePaths.TryAcquire(fixture.Profile);
        Assert.NotNull(held);
    }

    [Fact]
    public async Task ShutdownBudgetBoundsAStuckFlushAndKeepsTheLockDuringDrain()
    {
        await using var fixture = new ControlFixture();
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var flush = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var host = new FakeHost { Shutdown = flush.Task, IsIdle = false };
        var run = host.CreateDaemon(fixture).RunAsync(stop.Token);
        await host.Ready.Task.WaitAsync(Cancellation);
        await stop.CancelAsync();
        await UntilAsync(() => fixture.Clock.HasTimer(80));
        Assert.True(host.Interrupted);
        Assert.Null(ServicePaths.TryAcquire(fixture.Profile));
        fixture.Clock.Advance(80);
        await Assert.ThrowsAsync<TimeoutException>(() => run);
        Assert.Null(ServicePaths.TryAcquire(fixture.Profile));
        flush.TrySetResult();
        await UntilAsync(() =>
        {
            using var held = ServicePaths.TryAcquire(fixture.Profile);
            return held is not null;
        });
    }

    [Fact]
    public async Task StartupFailureReleasesLockAndDoesNotAnnounceReadiness()
    {
        await using var fixture = new ControlFixture();
        var host = new FakeHost { Startup = Task.FromException(new InvalidOperationException()) };
        await Assert.ThrowsAsync<InvalidOperationException>(() => host.CreateDaemon(fixture).RunAsync(Cancellation));
        Assert.Empty(host.Messages);
        Assert.True(host.Interrupted);
        using var free = ServicePaths.TryAcquire(fixture.Profile);
        Assert.NotNull(free);
    }

    [Fact]
    public async Task CancellationWhileWaitingDoesNotOpenHost()
    {
        await using var fixture = new ControlFixture();
        using var holder = ServicePaths.TryAcquire(fixture.Profile);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Cancellation);
        var host = new FakeHost();
        var run = host.CreateDaemon(fixture).RunAsync(stop.Token);
        await stop.CancelAsync();
        Assert.Equal(0, await run);
        Assert.False(host.Started);
        Assert.Null(host.Interrupted);
        Assert.Empty(host.Messages);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task NotifySupportsPrivateFilesystemAndAbstractDatagrams(bool useAbstract)
    {
        await using var fixture = new ControlFixture();
        Directory.CreateDirectory(fixture.Profile.RuntimeDirectory, CliConstants.PrivateDirectoryMode);
        var address = useAbstract ? $"@test-{Guid.NewGuid():N}" : fixture.PathName;
        using var socket = new Socket(AddressFamily.Unix, SocketType.Dgram, ProtocolType.Unspecified);
        socket.Bind(new UnixDomainSocketEndPoint(useAbstract ? "\0" + address[1..] : address));
        Systemd.Notify(address, Systemd.Ready);
        var data = new byte[128];
        var size = await socket.ReceiveAsync(data, Cancellation);
        Assert.Equal("READY=1", Encoding.UTF8.GetString(data, 0, size));
    }

    internal static async Task UntilAsync(Func<bool> condition)
    {
        while (!condition())
        {
            Cancellation.ThrowIfCancellationRequested();
            await Task.Yield();
        }
    }

    private sealed class FakeHost : IServiceHost
    {
        private readonly Channel<bool> ticks = Channel.CreateUnbounded<bool>();
        public TaskCompletionSource Ready { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool Started { get; private set; }
        public bool IsIdle { get; set; } = true;
        public bool? Interrupted { get; private set; }
        public int Waiting { get; private set; }
        public string? Executable { get; set; }
        public Action Wake { get; private set; } = null!;
        public List<string> Messages { get; } = [];
        public Task Startup { get; init; } = Task.CompletedTask;
        public Task Shutdown { get; init; } = Task.CompletedTask;
        public HandleCommand Handle { get; init; } = (_, _) => Task.FromResult(4);

        public Daemon CreateDaemon(ControlFixture fixture) =>
            new(fixture.Server, this, () => ServicePaths.TryAcquire(fixture.Profile), fixture.Clock, () => Executable, message =>
            {
                Messages.Add(message);
                if (message == Systemd.Ready) Ready.SetResult();
            }, () => Waiting++);

        public Task StartAsync(Action wake, CancellationToken cancellation)
        {
            Started = true;
            Wake = wake;
            return Startup;
        }

        public int Refreshes { get; private set; }

        public void Tick(bool allowScheduled, bool refreshMachine)
        {
            if (refreshMachine) Refreshes++;
            ticks.Writer.TryWrite(allowScheduled);
        }

        public ValueTask<bool> NextTickAsync() => ticks.Reader.ReadAsync(Cancellation);
        public Task<int> HandleAsync(CommandLine command, CommandTerminal terminal) => Handle(command, terminal);

        public Task ShutDownAsync(bool interrupted)
        {
            Interrupted = interrupted;
            return Shutdown;
        }
    }
}
