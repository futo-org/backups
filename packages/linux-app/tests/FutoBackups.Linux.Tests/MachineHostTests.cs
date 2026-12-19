using System.Collections.Concurrent;
using System.Threading.Channels;

using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.DBus;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class MachineHostTests
{
    private const string LogindName = "org.freedesktop.login1";
    private const string LogindPath = "/org/freedesktop/login1";
    private const string PowerName = "org.freedesktop.UPower";
    private const string PowerPath = "/org/freedesktop/UPower";
    private const string NetworkName = "org.freedesktop.NetworkManager";
    private const string NetworkPath = "/org/freedesktop/NetworkManager";
    private const string FenceInterface = "org.example.SignalFence";
    private const string FenceMember = "Reached";

    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan Brief = TimeSpan.FromMilliseconds(200);

    [Fact]
    public async Task WakingRaisesMachineChangedWhenTheMachineIsUnchanged()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        await server.RequestNameAsync(LogindName, RequestNameOptions.Default);
        await MachineProbeTests.FakeProperties.ServeAsync(server, PowerName, PowerPath, PowerName, new() { ["OnBattery"] = false });
        await ServeNetworkAsync(server);
        using var client = await bus.ConnectAsync();
        var work = new HostWork();
        using var host = await work.StartAsync(client);
        var before = host.Machine();
        var changes = 0;
        host.MachineChanged += () => changes++;

        SignalWake(server);
        await work.WaitForTaskAsync();

        Assert.Equal(0, changes);
        work.Publish();
        Assert.Equal(1, changes);
        Assert.Equal(before, host.Machine());
    }

    [Fact]
    public async Task PowerSignalsDuringARefreshReportTheNewStateOnce()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        var reading = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var reply = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var reads = 0;
        Task HoldFirstRefreshAsync()
        {
            if (Interlocked.Increment(ref reads) != 2) return Task.CompletedTask;
            reading.SetResult();
            return reply.Task.WaitAsync(Bound);
        }

        ConcurrentDictionary<string, object> power = new() { ["OnBattery"] = false };
        await MachineProbeTests.FakeProperties.ServeAsync(server, PowerName, PowerPath, PowerName, power, HoldFirstRefreshAsync);
        await ServeNetworkAsync(server);
        using var client = await bus.ConnectAsync();
        var work = new HostWork();
        using var host = await work.StartAsync(client, callTimeout: TimeSpan.FromMinutes(1));
        var fence = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var fenceWatch = await Bus.WatchSignalAsync(client, server.UniqueName!, PowerPath, FenceInterface, FenceMember,
            static (_, _) => true, _ => fence.TrySetResult());
        var changes = 0;
        host.MachineChanged += () => changes++;
        Assert.True(host.Machine().OnPower);

        SignalPower(server, onBattery: false);
        try
        {
            await reading.Task.WaitAsync(Bound, TestContext.Current.CancellationToken);
            power["OnBattery"] = true;
            SignalPower(server, onBattery: true);
            SignalPower(server, onBattery: true);
            SignalFence(server);
            await fence.Task.WaitAsync(Bound, TestContext.Current.CancellationToken);
        }
        finally
        {
            reply.SetResult();
        }

        await work.WaitForTaskAsync();
        Assert.Equal(2, work.Publish());
        Assert.False(host.Machine().OnPower);
        Assert.Equal(1, changes);
        Assert.Equal(3, Volatile.Read(ref reads));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task KeepAwakeHoldsTheLogindInhibitorUntilReleased(bool withSession)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var logind = await LogindTests.FakeLogind.ServeAsync(server, FakeLogindReply.Answers);
        using var client = await bus.ConnectAsync();
        using var host = await new HostWork().StartAsync(client, withSession: withSession);

        using (var hold = await Task.Run(host.KeepAwake, TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken))
        {
            Assert.IsType<SafeFileHandle>(hold);
            Assert.Equal([("sleep:idle", "FUTO Backups", "Backing up", "block-weak")], logind.Requests);
            Assert.False(await logind.InhibitorReleasedAsync(Brief));
        }

        Assert.True(await logind.InhibitorReleasedAsync(Bound));
    }

    [Fact]
    public async Task DisposingRemovesAllBusWatchesAndStopsUsbPolling()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        using var monitor = await bus.ConnectAsync();
        var removed = Channel.CreateUnbounded<string>();
        var token = TestContext.Current.CancellationToken;
        await monitor.BecomeMonitorAsync((error, message) =>
        {
            using (message)
            {
                if (error is not null) removed.Writer.TryComplete(error);
                else if (message.Message is { MessageType: MessageType.MethodCall, MemberAsString: "RemoveMatch", SignatureAsString: "s" } call)
                    removed.Writer.TryWrite(call.GetBodyReader().ReadString());
            }
        },
        [
            new MatchRule { Type = MessageType.MethodCall, Sender = client.UniqueName, Interface = Bus.DaemonName, Member = "RemoveMatch" },
        ]).WaitAsync(Bound, token);
        using var host = await new HostWork().StartAsync(client);
        using var usb = host.WatchUsbDevices();
        Assert.True(host.WatchesUsbDevices);

        host.Dispose();

        var watchedPaths = new HashSet<string> { LogindPath, PowerPath, NetworkPath };
        while (watchedPaths.Count > 0)
        {
            var rule = await removed.Reader.ReadAsync(token).AsTask().WaitAsync(Bound, token);
            watchedPaths.RemoveWhere(path => rule.Contains(path, StringComparison.Ordinal));
        }

        Assert.False(host.WatchesUsbDevices);
    }

    [Fact]
    public async Task RefreshForScheduleReportsAnUnchangedMachine()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        var work = new HostWork();
        using var host = await work.StartAsync(client);
        var changes = 0;
        host.MachineChanged += () => changes++;

        host.RefreshForSchedule();
        await work.WaitForTaskAsync();
        work.Publish();

        Assert.Equal(1, changes);
    }

    private static Task ServeNetworkAsync(DBusConnection server) =>
        MachineProbeTests.FakeProperties.ServeAsync(server, NetworkName, NetworkPath, NetworkName,
            new() { ["PrimaryConnectionType"] = NetworkManager.EthernetConnectionType });

    private static void SignalFence(DBusConnection server)
    {
        using var writer = server.GetMessageWriter();
        writer.WriteSignalHeader(null, PowerPath, FenceInterface, FenceMember, null);
        Assert.True(server.TrySendMessage(writer.CreateMessage()));
    }

    private static void SignalWake(DBusConnection server)
    {
        using var writer = server.GetMessageWriter();
        writer.WriteSignalHeader(null, LogindPath, "org.freedesktop.login1.Manager", "PrepareForSleep", "b");
        writer.WriteBool(false);
        Assert.True(server.TrySendMessage(writer.CreateMessage()));
    }

    private static void SignalPower(DBusConnection server, bool onBattery)
    {
        using var writer = server.GetMessageWriter();
        writer.WriteSignalHeader(null, PowerPath, Bus.PropertiesInterface, "PropertiesChanged", "sa{sv}as");
        writer.WriteString(PowerName);
        var changes = writer.WriteDictionaryStart();
        writer.WriteDictionaryEntryStart();
        writer.WriteString("OnBattery");
        writer.WriteVariantBool(onBattery);
        writer.WriteDictionaryEnd(changes);
        writer.WriteArray(Array.Empty<string>());
        Assert.True(server.TrySendMessage(writer.CreateMessage()));
    }

    internal sealed class HostWork
    {
        private readonly Channel<Task> tasks = Channel.CreateUnbounded<Task>();
        private readonly ConcurrentQueue<Action> publications = new();

        public async Task<MachineHost> StartAsync(DBusConnection privateConnection, TimeSpan? callTimeout = null, bool withSession = true)
        {
            var host = await Task.Run(() => new MachineHost(privateConnection, withSession ? privateConnection : null, LinuxApp.Id, () => "Backing up",
                () => false, Post, task => tasks.Writer.TryWrite(task), TimeProvider.System, () => [], callTimeout), TestContext.Current.CancellationToken);
            try
            {
                await WaitForTaskAsync();
                host.StartReportingMachineChanges();
                return host;
            }
            catch
            {
                host.Dispose();
                throw;
            }
        }

        public async Task WaitForTaskAsync()
        {
            var token = TestContext.Current.CancellationToken;
            var task = await tasks.Reader.ReadAsync(token).AsTask().WaitAsync(Bound, token);
            await task.WaitAsync(Bound, token);
        }

        public int Publish()
        {
            var count = 0;
            while (publications.TryDequeue(out var publication))
            {
                publication();
                count++;
            }

            return count;
        }

        private void Post(Action publication) => publications.Enqueue(publication);
    }
}
