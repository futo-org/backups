using System.Collections.Concurrent;

using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.DBus;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class MachineProbeTests
{
    private const string UPowerName = "org.freedesktop.UPower";
    private const string UPowerPath = "/org/freedesktop/UPower";
    private const string NetworkManagerName = "org.freedesktop.NetworkManager";
    private const string NetworkManagerPath = "/org/freedesktop/NetworkManager";

    private static readonly TimeSpan Brief = TimeSpan.FromMilliseconds(200);
    private static readonly TimeSpan StartupBound = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    [Theory]
    [InlineData(false, "802-3-ethernet", true, true)]
    [InlineData(true, "802-11-wireless", false, false)]
    public async Task PowerAndEthernetComeFromUPowerAndNetworkManager(bool onBattery, string primary, bool onPower, bool onEthernet)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, "org.freedesktop.UPower", "/org/freedesktop/UPower", "org.freedesktop.UPower", new() { ["OnBattery"] = onBattery });
        await FakeProperties.ServeAsync(services, "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", new() { ["PrimaryConnectionType"] = primary });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => throw new InvalidOperationException("NetworkManager answered"), () => []);

        var machine = await probe.ReadAsync();

        Assert.Equal(onPower, machine.OnPower);
        Assert.Equal(onEthernet, machine.OnEthernet);
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(2, false)]
    [InlineData(3, true)]
    [InlineData(4, false)]
    public async Task NetworkManagerSaysWhetherTheConnectionIsMetered(int answer, bool metered)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, NetworkManagerName, NetworkManagerPath, NetworkManagerName, new() { ["PrimaryConnectionType"] = "802-11-wireless", ["Metered"] = (uint)answer });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => false, () => []);

        var machine = await probe.ReadAsync();
        var startup = await ReadWithinOffTheBusThread(probe);

        Assert.Equal(metered, MachineStates.From(machine, []).OnMeteredConnection);
        Assert.Equal(metered, MachineStates.From(startup, []).OnMeteredConnection);
        Assert.Equal(metered, probe.Recheck(machine).OnMeteredConnection);
    }

    [Fact]
    public async Task AStuckUPowerFallsBackToMainsWithinTheBound()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var stuck = await SilentService.ServeAsync(bus, UPowerName, UPowerPath);
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, NetworkManagerName, NetworkManagerPath, NetworkManagerName, new() { ["PrimaryConnectionType"] = "802-3-ethernet" });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client, Brief), new NetworkManager(client), () => throw new InvalidOperationException("NetworkManager answered"), () => []);

        var machine = await probe.ReadAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.True(machine.OnPower);
        Assert.True(machine.OnEthernet);
        Assert.True(machine.EthernetFromNetworkManager);
    }

    [Fact]
    public async Task AStuckNetworkManagerFallsBackToTheKernel()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var stuck = await SilentService.ServeAsync(bus, NetworkManagerName, NetworkManagerPath);
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, UPowerName, UPowerPath, UPowerName, new() { ["OnBattery"] = true });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client, Brief), () => true, () => []);

        var machine = await probe.ReadAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.False(machine.OnPower);
        Assert.True(machine.OnEthernet);
        Assert.False(machine.EthernetFromNetworkManager);
    }

    [Fact]
    public async Task NetworkManagerIsAskedWhileUPowerHoldsItsReply()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var power = await SilentService.ServeAsync(bus, UPowerName, UPowerPath);
        using var network = await SilentService.ServeAsync(bus, NetworkManagerName, NetworkManagerPath);
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client, Limit * 2), new NetworkManager(client, Brief), () => true, () => []);

        var reading = probe.ReadAsync();
        await Task.WhenAll(power.Asked, network.Asked).WaitAsync(Limit, TestContext.Current.CancellationToken);
        power.AnswerWith(OnBattery);
        var machine = await reading.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.False(machine.OnPower);
        Assert.True(machine.OnEthernet);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task AStartupReadKeepsUPowersAnswerWhileNetworkManagerIsSilent(bool onBattery, bool onPower)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var stuck = await SilentService.ServeAsync(bus, NetworkManagerName, NetworkManagerPath);
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, UPowerName, UPowerPath, UPowerName, new() { ["OnBattery"] = onBattery });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => true, () => []);

        var machine = await ReadWithinOffTheBusThread(probe);

        Assert.Equal(onPower, machine.OnPower);
        Assert.True(machine.OnEthernet);
        Assert.False(machine.EthernetFromNetworkManager);
    }

    [Fact]
    public async Task AStartupReadTreatsAnUnansweredUPowerAsNotOnMains()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var stuck = await SilentService.ServeAsync(bus, UPowerName, UPowerPath);
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, NetworkManagerName, NetworkManagerPath, NetworkManagerName, new() { ["PrimaryConnectionType"] = "802-3-ethernet" });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => false, () => []);

        var machine = await ReadWithinOffTheBusThread(probe);

        Assert.False(machine.OnPower);
        Assert.True(machine.OnEthernet);
        Assert.True(machine.EthernetFromNetworkManager);
    }

    [Fact]
    public async Task AStuckServiceIsAskedOnlyOnce()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var silent = await SilentService.ServeAsync(bus, UPowerName, UPowerPath);
        using var client = await bus.ConnectAsync();
        var power = new UPower(client, Brief);

        var first = await power.OnBatteryAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);
        var second = await power.OnBatteryAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);
        await silent.PingAsync(client, Limit);

        Assert.Null(first);
        Assert.Null(second);
        Assert.Equal(1, silent.Calls);
    }

    [Fact]
    public async Task WithoutUPowerOrNetworkManagerItAssumesPowerAndAsksTheKernelAboutEthernet()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => true, () => [new AttachedUsbDevice(1, 2, "Dock")]);

        var machine = await probe.ReadAsync();

        Assert.True(machine.OnPower);
        Assert.True(machine.OnEthernet);
        Assert.Equal("Dock", Assert.Single(machine.UsbDevices).Name);
    }

    [Fact]
    public async Task RecheckAsksTheKernelAgainWithoutNetworkManager()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        var wired = true;
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => wired, () => []);

        var before = await probe.ReadAsync();
        Assert.True(before.OnEthernet);
        wired = false;

        Assert.False(probe.Recheck(before).OnEthernet);
    }

    [Fact]
    public async Task RecheckKeepsNetworkManagersAnswer()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var services = await bus.ConnectAsync();
        await FakeProperties.ServeAsync(services, "org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.NetworkManager", new() { ["PrimaryConnectionType"] = "802-3-ethernet" });
        using var client = await bus.ConnectAsync();
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => throw new InvalidOperationException("NetworkManager answered"), () => []);

        Assert.True(probe.Recheck(await probe.ReadAsync()).OnEthernet);
    }

    [Fact]
    public async Task OnlyAnAsynchronousRefreshRescansUsbDevices()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        IReadOnlyList<AttachedUsbDevice> attached = [new(0x0bda, 0x8153, "USB dock")];
        var probe = new MachineProbe(new UPower(client), new NetworkManager(client), () => true, () => attached);

        var before = await probe.ReadAsync();
        Assert.Single(before.UsbDevices);
        attached = [];

        Assert.Equal(before.UsbDevices, probe.Recheck(before).UsbDevices);
        Assert.Empty((await probe.ReadAsync()).UsbDevices);
    }

    internal sealed class FakeProperties(string path, string @interface, ConcurrentDictionary<string, object> values,
        Func<Task>? beforeReply) : IPathMethodHandler
    {
        public string Path => path;

        public bool HandlesChildPaths => false;

        public static Task ServeAsync(DBusConnection connection, string name, string path, string @interface,
            ConcurrentDictionary<string, object> values, Func<Task>? beforeReply = null) => Task.Run(async () =>
        {
            connection.AddMethodHandler(new FakeProperties(path, @interface, values, beforeReply));
            await connection.RequestNameAsync(name, RequestNameOptions.Default).ConfigureAwait(false);
        });

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            if (request.InterfaceAsString != "org.freedesktop.DBus.Properties" || request.MemberAsString != "Get" || request.SignatureAsString != "ss")
            {
                context.ReplyUnknownMethodError();
                return ValueTask.CompletedTask;
            }

            var reader = request.GetBodyReader();
            var requested = reader.ReadString();
            if (requested != @interface)
            {
                context.ReplyError("org.freedesktop.DBus.Error.UnknownInterface", $"No interface {requested}");
                return ValueTask.CompletedTask;
            }

            if (!values.TryGetValue(reader.ReadString(), out var value))
            {
                context.ReplyError("org.freedesktop.DBus.Error.UnknownProperty", "No such property");
                return ValueTask.CompletedTask;
            }

            return ReplyAsync(context, value);
        }

        private async ValueTask ReplyAsync(MethodContext context, object value)
        {
            if (beforeReply is not null)
            {
                await beforeReply().ConfigureAwait(false);
            }

            using var writer = context.CreateReplyWriter("v");
            if (value is bool flag)
            {
                writer.WriteVariantBool(flag);
            }
            else if (value is uint number)
            {
                writer.WriteVariantUInt32(number);
            }
            else
            {
                writer.WriteVariantString((string)value);
            }

            context.Reply(writer.CreateMessage());
        }
    }

    private static Task<MachineSnapshot> ReadWithinOffTheBusThread(MachineProbe probe) => Task.Run(() => probe.ReadWithin(StartupBound));

    private static void OnBattery(MethodContext context)
    {
        using var writer = context.CreateReplyWriter("v");
        writer.WriteVariantBool(true);
        context.Reply(writer.CreateMessage());
    }
}
