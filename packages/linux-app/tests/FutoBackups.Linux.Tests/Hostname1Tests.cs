using FutoBackups.Linux.Platform.DBus;

namespace FutoBackups.Linux.Tests;

public sealed class Hostname1Tests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    [Fact]
    public async Task AStuckHostnameFallsBackToTheMachineName()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var hostname = await SilentService.ServeAsync(bus, "org.freedesktop.hostname1", "/org/freedesktop/hostname1");
        using var client = await bus.ConnectAsync();

        var name = await new Hostname1(client, TimeSpan.FromMilliseconds(200)).ComputerNameAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);
        await hostname.PingAsync(client, Limit);

        Assert.Equal(Environment.MachineName, name);
        Assert.Equal(1, hostname.Calls);
    }
}
