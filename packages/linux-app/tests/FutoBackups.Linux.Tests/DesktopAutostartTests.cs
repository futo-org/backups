using System.Collections.Concurrent;
using System.Globalization;

using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.DBus;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class DesktopAutostartTests
{
    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan Brief = TimeSpan.FromMilliseconds(200);

    [Theory]
    [InlineData("sway")]
    [InlineData("i3")]
    [InlineData("Hyprland")]
    [InlineData("niri")]
    [InlineData("river")]
    [InlineData("labwc:wlroots")]
    [InlineData("")]
    [InlineData(null)]
    public void AWindowManagerWithoutTheAutostartTargetSkipsLoginItems(string? desktop) =>
        Assert.True(DesktopAutostart.SkipsLoginItems(desktop, targetActive: false, startedAtLogin: false));

    [Theory]
    [InlineData("GNOME")]
    [InlineData("ubuntu:GNOME")]
    [InlineData("GNOME-Flashback:GNOME")]
    [InlineData("KDE")]
    [InlineData("XFCE")]
    [InlineData("xfce")]
    [InlineData("X-Cinnamon")]
    [InlineData("MATE")]
    [InlineData("LXQt")]
    [InlineData("Budgie:GNOME")]
    [InlineData("Unity:Unity7:ubuntu")]
    [InlineData("Pantheon")]
    [InlineData(" KDE ")]
    public void ADesktopThatRunsAutostartStartsLoginItems(string desktop) =>
        Assert.False(DesktopAutostart.SkipsLoginItems(desktop, targetActive: false, startedAtLogin: false));

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public void ACosmicSessionStartsLoginItemsOnlyThroughTheTarget(bool targetActive, bool skips) =>
        Assert.Equal(skips, DesktopAutostart.SkipsLoginItems("COSMIC", targetActive, startedAtLogin: false));

    [Theory]
    [InlineData("sway")]
    [InlineData("Hyprland")]
    [InlineData(null)]
    public void AnActiveAutostartTargetStartsLoginItems(string? desktop) =>
        Assert.False(DesktopAutostart.SkipsLoginItems(desktop, targetActive: true, startedAtLogin: false));

    [Theory]
    [InlineData("sway")]
    [InlineData("i3")]
    public void AnAppStartedAtLoginKnowsLoginItemsRun(string desktop) =>
        Assert.False(DesktopAutostart.SkipsLoginItems(desktop, targetActive: false, startedAtLogin: true));

    [Theory]
    [InlineData("active", true)]
    [InlineData("activating", true)]
    [InlineData("reloading", true)]
    [InlineData("inactive", false)]
    [InlineData("failed", false)]
    [InlineData("deactivating", false)]
    public async Task TheTargetCountsAsActiveWhileSystemdRunsIt(string state, bool active)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        var systemd = await FakeSystemd.ServeAsync(server, new Dictionary<string, string> { [DesktopAutostart.Target] = state });
        using var client = await bus.ConnectAsync();

        var answer = await new SystemdUser(client).IsActiveAsync(DesktopAutostart.Target).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(active, answer);
        Assert.Equal([DesktopAutostart.Target], systemd.Asked);
    }

    [Fact]
    public async Task ATargetSystemdHasNotLoadedIsInactive()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        var systemd = await FakeSystemd.ServeAsync(server, new Dictionary<string, string>());
        using var client = await bus.ConnectAsync();

        Assert.False(await new SystemdUser(client).IsActiveAsync(DesktopAutostart.Target).WaitAsync(Bound, TestContext.Current.CancellationToken));
        Assert.Equal([DesktopAutostart.Target], systemd.Asked);
    }

    [Fact]
    public async Task WithoutASystemdUserManagerTheTargetIsInactive()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();

        Assert.False(await new SystemdUser(client).IsActiveAsync(DesktopAutostart.Target).WaitAsync(Bound, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task AStuckSystemdCountsAsInactiveAtTheDeadline()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var silent = await SilentService.ServeAsync(bus, SystemdUser.Destination, SystemdUser.ManagerPath);
        using var client = await bus.ConnectAsync();

        var active = await new SystemdUser(client, Brief).IsActiveAsync(DesktopAutostart.Target).WaitAsync(Bound, TestContext.Current.CancellationToken);
        await silent.PingAsync(client, Bound);

        Assert.False(active);
        Assert.Equal(1, silent.Calls);
    }

    [Theory]
    [InlineData("sway", "inactive", false, true)]
    [InlineData("sway", "active", false, false)]
    [InlineData("sway", "inactive", true, false)]
    [InlineData("GNOME", "inactive", false, false)]
    public async Task TheSessionIsReadFromTheDesktopAndTheTarget(string desktop, string target, bool startedAtLogin, bool skips)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        await FakeSystemd.ServeAsync(server, new Dictionary<string, string> { [DesktopAutostart.Target] = target });
        using var client = await bus.ConnectAsync();

        var autostart = new DesktopAutostart(desktop, startedAtLogin);
        var systemd = new SystemdUser(client);
        await autostart.RefreshAsync(() => systemd.IsActiveAsync(DesktopAutostart.Target)).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal(skips, autostart.LoginItemsSkipped);
    }

    [Fact]
    public async Task RefreshingAfterTheTargetStartsClearsTheWarning()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        var units = new ConcurrentDictionary<string, string> { [DesktopAutostart.Target] = "inactive" };
        var fake = await FakeSystemd.ServeAsync(server, units);
        using var client = await bus.ConnectAsync();
        var systemd = new SystemdUser(client);
        var autostart = new DesktopAutostart("sway", startedAtLogin: false);
        var changes = new List<bool>();
        autostart.LoginItemsSkippedChanged += () => changes.Add(autostart.LoginItemsSkipped);

        await autostart.RefreshAsync(() => systemd.IsActiveAsync(DesktopAutostart.Target)).WaitAsync(Bound, TestContext.Current.CancellationToken);
        Assert.True(autostart.LoginItemsSkipped);

        units[DesktopAutostart.Target] = "active";
        await autostart.RefreshAsync(() => systemd.IsActiveAsync(DesktopAutostart.Target)).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.False(autostart.LoginItemsSkipped);
        Assert.Equal([true, false], changes);
        Assert.Equal([DesktopAutostart.Target, DesktopAutostart.Target], fake.Asked);
    }

    [Fact]
    public async Task AnOlderReadCannotRestoreTheWarningAfterANewerRead()
    {
        var autostart = new DesktopAutostart("sway", startedAtLogin: false);
        var oldTargetState = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var oldRead = autostart.RefreshAsync(() => oldTargetState.Task);

        await autostart.RefreshAsync(() => Task.FromResult(true));
        oldTargetState.SetResult(false);
        await oldRead.WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.False(autostart.LoginItemsSkipped);
    }

    [Fact]
    public async Task AReadInProgressCannotRestoreTheWarningAfterALoginLaunch()
    {
        var autostart = new DesktopAutostart("sway", startedAtLogin: false);
        await autostart.RefreshAsync(() => Task.FromResult(false));
        Assert.True(autostart.LoginItemsSkipped);
        var targetState = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var read = autostart.RefreshAsync(() => targetState.Task);

        autostart.MarkStartedAtLogin();
        Assert.False(autostart.LoginItemsSkipped);
        targetState.SetResult(false);
        await read.WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.False(autostart.LoginItemsSkipped);
    }

    private sealed class FakeSystemd(IReadOnlyDictionary<string, string> units) : IPathMethodHandler
    {
        private const string UnitPathPrefix = SystemdUser.ManagerPath + "/unit/";

        private readonly ConcurrentQueue<string> asked = [];

        public string Path => SystemdUser.ManagerPath;

        public bool HandlesChildPaths => true;

        public string[] Asked => [.. asked];

        public static Task<FakeSystemd> ServeAsync(DBusConnection connection, IReadOnlyDictionary<string, string> units) => Task.Run(async () =>
        {
            var systemd = new FakeSystemd(units);
            connection.AddMethodHandler(systemd);
            await connection.RequestNameAsync(SystemdUser.Destination, RequestNameOptions.Default).ConfigureAwait(false);
            return systemd;
        });

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            var reader = request.GetBodyReader();
            switch (request.MemberAsString)
            {
                case "GetUnit" when request.InterfaceAsString == SystemdUser.ManagerInterface && request.PathAsString == SystemdUser.ManagerPath:
                    var unit = reader.ReadString();
                    asked.Enqueue(unit);
                    if (units.ContainsKey(unit))
                    {
                        Reply(context, "o", (ref MessageWriter writer) => writer.WriteObjectPath(UnitPathPrefix + Escaped(unit)));
                    }
                    else
                    {
                        context.ReplyError("org.freedesktop.systemd1.NoSuchUnit", $"Unit {unit} not loaded.");
                    }

                    break;
                case "Get" when request.InterfaceAsString == "org.freedesktop.DBus.Properties" && request.PathAsString is { } path && path.StartsWith(UnitPathPrefix, StringComparison.Ordinal):
                    var name = units.Keys.Single(key => UnitPathPrefix + Escaped(key) == path);
                    if (reader.ReadString() == SystemdUser.UnitInterface && reader.ReadString() == "ActiveState")
                    {
                        Reply(context, "v", (ref MessageWriter writer) => writer.WriteVariantString(units[name]));
                    }
                    else
                    {
                        context.ReplyError("org.freedesktop.DBus.Error.UnknownProperty", "Unknown property");
                    }

                    break;
                default:
                    context.ReplyUnknownMethodError();
                    break;
            }

            return ValueTask.CompletedTask;
        }

        private static string Escaped(string unit) =>
            string.Concat(unit.Select(character => char.IsAsciiLetterOrDigit(character) ? char.ToString(character) : string.Create(CultureInfo.InvariantCulture, $"_{(int)character:x2}")));

        private delegate void BodyWriter(ref MessageWriter writer);

        private static void Reply(MethodContext context, string signature, BodyWriter body)
        {
            var writer = context.CreateReplyWriter(signature);
            try
            {
                body(ref writer);
                context.Reply(writer.CreateMessage());
            }
            finally
            {
                writer.Dispose();
            }
        }
    }
}
