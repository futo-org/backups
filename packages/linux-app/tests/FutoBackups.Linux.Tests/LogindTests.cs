using System.IO.Pipes;
using System.Runtime.CompilerServices;

using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.DBus;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public enum FakeLogindReply
{
    Answers,
    Holds,
    Refuses,
    RejectsBlockWeak,
}

public enum FakePowerManagementReply
{
    Answers,
    Holds,
}

public sealed class LogindTests
{
    private static readonly TimeSpan Bound = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan Brief = TimeSpan.FromMilliseconds(200);

    [Fact]
    public async Task AnAnsweredInhibitHoldsSleepUntilTheHandleIsDisposed()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Answers);
        using var client = await bus.ConnectAsync();

        var hold = await Task.Run(() => new SleepInhibitor(new Logind(client), new PowerManagement(client), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.IsType<SafeFileHandle>(hold);
        Assert.Equal([("sleep:idle", "FUTO Backups", "Backing up", "block-weak")], fake.Requests);
        Assert.False(await fake.InhibitorReleasedAsync(Brief));
        hold.Dispose();
        Assert.True(await fake.InhibitorReleasedAsync(Bound));
    }

    [Fact]
    public async Task HeadlessInhibitionHoldsOnlyLogindAndReleasesTheHandle()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var logind = await FakeLogind.ServeAsync(server, FakeLogindReply.Answers);
        using var desktop = await FakePowerManagement.ServeAsync(server, FakePowerManagementReply.Answers);
        var gnome = await FakeGnomeSession.ServeAsync(server);
        using var client = await bus.ConnectAsync();

        using (var hold = await Task.Run(() => SleepInhibitor.InhibitSystem(new Logind(client), "FUTO Backups", "Backing up"),
            TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken))
        {
            Assert.IsType<SafeFileHandle>(hold);
            Assert.Equal([("sleep:idle", "FUTO Backups", "Backing up", "block-weak")], logind.Requests);
            Assert.Empty(desktop.Requests);
            Assert.Empty(gnome.Requests);
            Assert.False(await logind.InhibitorReleasedAsync(Brief));
        }

        Assert.True(await logind.InhibitorReleasedAsync(Bound));
    }

    [Fact]
    public async Task PlatformKeepAwakeUsesTheWeakHoldWithoutAGtkApplication()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Answers);
        using var client = await bus.ConnectAsync();
        using var machine = await new MachineHostTests.HostWork().StartAsync(client);
        var platform = (LinuxPlatform)RuntimeHelpers.GetUninitializedObject(typeof(LinuxPlatform));
        PlatformMachine(platform) = machine;

        using (var hold = await Task.Run(platform.KeepAwake, TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken))
        {
            Assert.IsType<SafeFileHandle>(hold);
            Assert.Equal([("sleep:idle", "FUTO Backups", "Backing up", "block-weak")], fake.Requests);
            Assert.False(await fake.InhibitorReleasedAsync(Brief));
        }

        Assert.True(await fake.InhibitorReleasedAsync(Bound));
    }

    [UnsafeAccessor(UnsafeAccessorKind.Field, Name = "machine")]
    private static extern ref MachineHost PlatformMachine(LinuxPlatform platform);

    [Fact]
    public async Task ALogindWithoutBlockWeakIsAskedToBlock()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.RejectsBlockWeak);
        using var client = await bus.ConnectAsync();

        var hold = await Task.Run(() => new SleepInhibitor(new Logind(client), new PowerManagement(client), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.IsType<SafeFileHandle>(hold);
        Assert.Equal(["block-weak", "block"], fake.Requests.Select(request => request.Mode));
        hold.Dispose();
        Assert.True(await fake.InhibitorReleasedAsync(Bound));
    }

    [Fact]
    public async Task ALateBlockWeakReplyIsNotFollowedByBlock()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Holds);
        using var client = await bus.ConnectAsync();

        using var hold = await Task.Run(() => new SleepInhibitor(new Logind(client, Brief), new PowerManagement(client, Brief), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);
        await fake.Held.WaitAsync(Bound, TestContext.Current.CancellationToken);
        fake.Release();

        Assert.True(await fake.InhibitorReleasedAsync(Bound));
        Assert.IsNotType<SafeFileHandle>(hold);
        Assert.Equal(["block-weak"], fake.Requests.Select(request => request.Mode));
    }

    [Fact]
    public async Task ARefusedBlockWeakIsNotFollowedByBlock()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Refuses);
        using var client = await bus.ConnectAsync();

        using var hold = await Task.Run(() => new SleepInhibitor(new Logind(client), new PowerManagement(client), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.IsNotType<SafeFileHandle>(hold);
        Assert.Equal(["block-weak"], fake.Requests.Select(request => request.Mode));
    }

    [Fact]
    public async Task TheDesktopHoldsOffIdleSleepUntilTheHoldIsDisposed()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var logind = await FakeLogind.ServeAsync(server, FakeLogindReply.Answers);
        using var desktop = await FakePowerManagement.ServeAsync(server, FakePowerManagementReply.Answers);
        using var client = await bus.ConnectAsync();

        var hold = await Task.Run(() => new SleepInhibitor(new Logind(client), new PowerManagement(client), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal([("FUTO Backups", "Backing up")], desktop.Requests);
        Assert.Equal(["block-weak"], logind.Requests.Select(request => request.Mode));
        Assert.Null(await desktop.UnInhibitedAsync(Brief));
        Assert.False(await logind.InhibitorReleasedAsync(Brief));
        hold.Dispose();
        Assert.Equal(FakePowerManagement.Cookie, await desktop.UnInhibitedAsync(Bound));
        Assert.True(await logind.InhibitorReleasedAsync(Bound));
    }

    [Theory]
    [InlineData(FakeLogindReply.Answers)]
    [InlineData(FakeLogindReply.RejectsBlockWeak)]
    public async Task GnomeHoldsOffAutomaticSuspendButNotTheIdleScreenWhicheverLockLogindGrants(FakeLogindReply granted)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var logind = await FakeLogind.ServeAsync(server, granted);
        var gnome = await FakeGnomeSession.ServeAsync(server);
        using var client = await bus.ConnectAsync();

        var hold = await Task.Run(() => new SleepInhibitor(new Logind(client), new PowerManagement(client), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Equal([(LinuxApp.Id, 0U, "Backing up", 4U)], gnome.Requests);
        Assert.Null(await gnome.UninhibitedAsync(Brief));
        Assert.False(await logind.InhibitorReleasedAsync(Brief));
        hold.Dispose();
        Assert.Equal(FakeGnomeSession.Cookie, await gnome.UninhibitedAsync(Bound));
        Assert.True(await logind.InhibitorReleasedAsync(Bound));
    }

    [Fact]
    public async Task WithoutAPowerManagerTheLogindLockIsTakenWithoutWaiting()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Answers);
        using var client = await bus.ConnectAsync();

        using var hold = await Task.Run(() => new SleepInhibitor(new Logind(client), new PowerManagement(client, Bound * 2), new GnomeSession(client, LinuxApp.Id, Bound * 2)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.IsType<SafeFileHandle>(hold);
        Assert.Equal(["block-weak"], fake.Requests.Select(request => request.Mode));
    }

    [Fact]
    public async Task ASilentPowerManagerDelaysTheSleepInhibitorOnlyOnceAndALateCookieIsUnInhibited()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakePowerManagement.ServeAsync(server, FakePowerManagementReply.Holds);
        using var client = await bus.ConnectAsync();
        var inhibitor = new SleepInhibitor(new Logind(client), new PowerManagement(client, Brief), new GnomeSession(client, LinuxApp.Id));

        using var first = await Task.Run(() => inhibitor.Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);
        using var second = await Task.Run(() => inhibitor.Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);
        await fake.Held.WaitAsync(Bound, TestContext.Current.CancellationToken);
        fake.Release();

        Assert.Equal(FakePowerManagement.Cookie, await fake.UnInhibitedAsync(Bound));
        Assert.Single(fake.Requests);
    }

    [Fact]
    public async Task AnUnInhibitToASilentPowerManagerGivesUpAtTheDeadline()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var silent = await SilentService.ServeAsync(bus, "org.freedesktop.PowerManagement", "/org/freedesktop/PowerManagement/Inhibit");
        using var client = await bus.ConnectAsync();

        await new PowerManagement(client, Brief).UnInhibitAsync(FakePowerManagement.Cookie).WaitAsync(Bound, TestContext.Current.CancellationToken);
        await silent.PingAsync(client, Bound);

        Assert.Equal(1, silent.Calls);
    }

    [Fact]
    public async Task WithoutAPowerManagerNothingIsInhibitedOnTheDesktop()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();
        var desktop = new PowerManagement(client);

        Assert.Null(await desktop.InhibitAsync("FUTO Backups", "Backing up").WaitAsync(Bound, TestContext.Current.CancellationToken));
        await desktop.UnInhibitAsync(FakePowerManagement.Cookie).WaitAsync(Bound, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task AnUnInhibitOnAClosedConnectionIsDropped()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        var client = await bus.ConnectAsync();
        client.Dispose();

        await new PowerManagement(client).UnInhibitAsync(FakePowerManagement.Cookie).WaitAsync(Bound, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task AStuckLogindDelaysTheSleepInhibitorOnlyOnce()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var silent = await SilentService.ServeAsync(bus, "org.freedesktop.login1", "/org/freedesktop/login1");
        using var client = await bus.ConnectAsync();

        var inhibitor = new SleepInhibitor(new Logind(client, Brief), new PowerManagement(client, Brief), new GnomeSession(client, LinuxApp.Id));
        Task<IDisposable> AcquireAsync() => Task.Run(() => inhibitor.Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken)
            .WaitAsync(Bound, TestContext.Current.CancellationToken);

        using (var first = await AcquireAsync())
        {
            Assert.IsNotType<SafeFileHandle>(first);
        }

        using var second = await AcquireAsync();
        await silent.PingAsync(client, Bound);

        Assert.IsNotType<SafeFileHandle>(second);
        Assert.Equal(1, silent.Calls);
    }

    [Fact]
    public async Task AWithheldReplyGivesUpAtTheDeadline()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Holds);
        using var client = await bus.ConnectAsync();
        var logind = new Logind(client, Brief);

        var handle = await logind.InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken);
        using var hold = await Task.Run(() => new SleepInhibitor(logind, new PowerManagement(client, Brief), new GnomeSession(client, LinuxApp.Id)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Null(handle);
        Assert.IsNotType<SafeFileHandle>(hold);
    }

    [Fact]
    public async Task AReplyAfterTheDeadlineReleasesItsInhibitor()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Holds);
        using var client = await bus.ConnectAsync();

        var handle = await new Logind(client, Brief).InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken);
        await fake.Held.WaitAsync(Bound, TestContext.Current.CancellationToken);
        fake.Release();

        Assert.Null(handle);
        Assert.True(await fake.InhibitorReleasedAsync(Bound));
    }

    [Fact]
    public async Task AStuckLogindIsAskedOnlyOnce()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var silent = await SilentService.ServeAsync(bus, "org.freedesktop.login1", "/org/freedesktop/login1");
        using var client = await bus.ConnectAsync();
        var logind = new Logind(client, Brief);

        var first = await logind.InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken);
        var second = await logind.InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken);
        await silent.PingAsync(client, Bound);

        Assert.Null(first);
        Assert.Null(second);
        Assert.Equal(1, silent.Calls);
    }

    [Fact]
    public async Task ALogindThatAnswersLateIsAskedAgain()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Holds);
        using var client = await bus.ConnectAsync();
        var logind = new Logind(client, Brief);

        var first = await logind.InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken);
        await fake.Held.WaitAsync(Bound, TestContext.Current.CancellationToken);
        fake.Release();
        Assert.True(await fake.InhibitorReleasedAsync(Bound));
        var second = await logind.InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.Null(first);
        Assert.Null(second);
        Assert.Equal(2, fake.Requests.Count);
    }

    [Fact]
    public async Task ARefusedInhibitHoldsNothing()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var server = await bus.ConnectAsync();
        using var fake = await FakeLogind.ServeAsync(server, FakeLogindReply.Refuses);
        using var client = await bus.ConnectAsync();

        Assert.Null(await new Logind(client).InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task WithoutLogindNothingIsInhibited()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var client = await bus.ConnectAsync();

        Assert.Null(await new Logind(client).InhibitAsync("sleep:idle", "FUTO Backups", "Backing up", "block").WaitAsync(Bound, TestContext.Current.CancellationToken));
    }

    internal sealed class FakeLogind(FakeLogindReply reply) : IPathMethodHandler, IDisposable
    {
        private readonly Lock gate = new();
        private readonly TaskCompletionSource held = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly List<MethodContext> withheld = [];
        private readonly List<AnonymousPipeServerStream> inhibitors = [];
        private readonly List<(string What, string Who, string Why, string Mode)> requests = [];
        private Task<int>? closed;

        public IReadOnlyList<(string What, string Who, string Why, string Mode)> Requests
        {
            get
            {
                lock (gate)
                {
                    return [.. requests];
                }
            }
        }

        public Task Held => held.Task;

        public string Path => "/org/freedesktop/login1";

        public bool HandlesChildPaths => false;

        public static Task<FakeLogind> ServeAsync(DBusConnection connection, FakeLogindReply reply) => Task.Run(async () =>
        {
            var logind = new FakeLogind(reply);
            connection.AddMethodHandler(logind);
            await connection.RequestNameAsync("org.freedesktop.login1", RequestNameOptions.Default).ConfigureAwait(false);
            return logind;
        });

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            if (request.InterfaceAsString != "org.freedesktop.login1.Manager" || request.MemberAsString != "Inhibit" || request.SignatureAsString != "ssss")
            {
                context.ReplyUnknownMethodError();
                return ValueTask.CompletedTask;
            }

            var reader = request.GetBodyReader();
            var asked = (What: reader.ReadString(), Who: reader.ReadString(), Why: reader.ReadString(), Mode: reader.ReadString());
            lock (gate)
            {
                requests.Add(asked);
            }

            switch (reply)
            {
                case FakeLogindReply.Answers:
                    Answer(context);
                    break;
                case FakeLogindReply.Holds:
                    context.DisposesAsynchronously = true;
                    lock (gate)
                    {
                        withheld.Add(context);
                    }

                    held.TrySetResult();
                    break;
                case FakeLogindReply.Refuses:
                    context.ReplyError("org.freedesktop.DBus.Error.AccessDenied", "Permission denied");
                    break;
                case FakeLogindReply.RejectsBlockWeak when asked.Mode == "block-weak":
                    context.ReplyError("org.freedesktop.DBus.Error.InvalidArgs", "Invalid mode specification block-weak");
                    break;
                case FakeLogindReply.RejectsBlockWeak:
                    Answer(context);
                    break;
            }

            return ValueTask.CompletedTask;
        }

        public void Release()
        {
            foreach (var context in Withdrawn())
            {
                using (context)
                {
                    Answer(context);
                }
            }
        }

        public async Task<bool> InhibitorReleasedAsync(TimeSpan bound)
        {
            lock (gate)
            {
                closed ??= Assert.Single(inhibitors).ReadAsync(new byte[1], TestContext.Current.CancellationToken).AsTask();
            }

            return await Task.WhenAny(closed, Task.Delay(bound, TestContext.Current.CancellationToken)) == closed && await closed == 0;
        }

        public void Dispose()
        {
            foreach (var context in Withdrawn())
            {
                context.Dispose();
            }

            lock (gate)
            {
                foreach (var inhibitor in inhibitors)
                {
                    inhibitor.Dispose();
                }
            }
        }

        private MethodContext[] Withdrawn()
        {
            lock (gate)
            {
                MethodContext[] contexts = [.. withheld];
                withheld.Clear();
                return contexts;
            }
        }

        private void Answer(MethodContext context)
        {
            var inhibitor = new AnonymousPipeServerStream(PipeDirection.In);
            lock (gate)
            {
                inhibitors.Add(inhibitor);
            }

            var writer = context.CreateReplyWriter("h");
            try
            {
                writer.WriteHandle(inhibitor.ClientSafePipeHandle);
                context.Reply(writer.CreateMessage());
            }
            finally
            {
                writer.Dispose();
            }

            inhibitor.DisposeLocalCopyOfClientHandle();
        }
    }

    private sealed class FakePowerManagement(FakePowerManagementReply reply) : IPathMethodHandler, IDisposable
    {
        public const uint Cookie = 4242;

        private readonly Lock gate = new();
        private readonly TaskCompletionSource held = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource<uint> uninhibited = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly List<MethodContext> withheld = [];
        private readonly List<(string Application, string Reason)> requests = [];

        public IReadOnlyList<(string Application, string Reason)> Requests
        {
            get
            {
                lock (gate)
                {
                    return [.. requests];
                }
            }
        }

        public Task Held => held.Task;

        public string Path => "/org/freedesktop/PowerManagement/Inhibit";

        public bool HandlesChildPaths => false;

        public static Task<FakePowerManagement> ServeAsync(DBusConnection connection, FakePowerManagementReply reply) => Task.Run(async () =>
        {
            var desktop = new FakePowerManagement(reply);
            connection.AddMethodHandler(desktop);
            await connection.RequestNameAsync("org.freedesktop.PowerManagement", RequestNameOptions.Default).ConfigureAwait(false);
            return desktop;
        });

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            if (request.InterfaceAsString != "org.freedesktop.PowerManagement.Inhibit")
            {
                context.ReplyUnknownMethodError();
            }
            else if (request.MemberAsString == "Inhibit" && request.SignatureAsString == "ss")
            {
                Inhibit(context);
            }
            else if (request.MemberAsString == "UnInhibit" && request.SignatureAsString == "u")
            {
                uninhibited.TrySetResult(request.GetBodyReader().ReadUInt32());
                using var writer = context.CreateReplyWriter(null);
                context.Reply(writer.CreateMessage());
            }
            else
            {
                context.ReplyUnknownMethodError();
            }

            return ValueTask.CompletedTask;
        }

        public void Release()
        {
            foreach (var context in Withdrawn())
            {
                using (context)
                {
                    Answer(context);
                }
            }
        }

        public async Task<uint?> UnInhibitedAsync(TimeSpan bound) =>
            await Task.WhenAny(uninhibited.Task, Task.Delay(bound, TestContext.Current.CancellationToken)) == uninhibited.Task ? await uninhibited.Task : null;

        public void Dispose()
        {
            foreach (var context in Withdrawn())
            {
                context.Dispose();
            }
        }

        private static void Answer(MethodContext context)
        {
            using var writer = context.CreateReplyWriter("u");
            writer.WriteUInt32(Cookie);
            context.Reply(writer.CreateMessage());
        }

        private void Inhibit(MethodContext context)
        {
            var reader = context.Request.GetBodyReader();
            var asked = (Application: reader.ReadString(), Reason: reader.ReadString());
            lock (gate)
            {
                requests.Add(asked);
            }

            if (reply == FakePowerManagementReply.Answers)
            {
                Answer(context);
                return;
            }

            context.DisposesAsynchronously = true;
            lock (gate)
            {
                withheld.Add(context);
            }

            held.TrySetResult();
        }

        private MethodContext[] Withdrawn()
        {
            lock (gate)
            {
                MethodContext[] contexts = [.. withheld];
                withheld.Clear();
                return contexts;
            }
        }
    }

    private sealed class FakeGnomeSession : IPathMethodHandler
    {
        public const uint Cookie = 2424;

        private readonly Lock gate = new();
        private readonly TaskCompletionSource<uint> uninhibited = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly List<(string AppId, uint Toplevel, string Reason, uint Flags)> requests = [];

        public IReadOnlyList<(string AppId, uint Toplevel, string Reason, uint Flags)> Requests
        {
            get
            {
                lock (gate)
                {
                    return [.. requests];
                }
            }
        }

        public string Path => "/org/gnome/SessionManager";

        public bool HandlesChildPaths => false;

        public static Task<FakeGnomeSession> ServeAsync(DBusConnection connection) => Task.Run(async () =>
        {
            var session = new FakeGnomeSession();
            connection.AddMethodHandler(session);
            await connection.RequestNameAsync("org.gnome.SessionManager", RequestNameOptions.Default).ConfigureAwait(false);
            return session;
        });

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            if (request.InterfaceAsString == "org.gnome.SessionManager" && request.MemberAsString == "Inhibit" && request.SignatureAsString == "susu")
            {
                var reader = request.GetBodyReader();
                var asked = (AppId: reader.ReadString(), Toplevel: reader.ReadUInt32(), Reason: reader.ReadString(), Flags: reader.ReadUInt32());
                lock (gate)
                {
                    requests.Add(asked);
                }

                using var writer = context.CreateReplyWriter("u");
                writer.WriteUInt32(Cookie);
                context.Reply(writer.CreateMessage());
            }
            else if (request.InterfaceAsString == "org.gnome.SessionManager" && request.MemberAsString == "Uninhibit" && request.SignatureAsString == "u")
            {
                uninhibited.TrySetResult(request.GetBodyReader().ReadUInt32());
                using var writer = context.CreateReplyWriter(null);
                context.Reply(writer.CreateMessage());
            }
            else
            {
                context.ReplyUnknownMethodError();
            }

            return ValueTask.CompletedTask;
        }

        public async Task<uint?> UninhibitedAsync(TimeSpan bound) =>
            await Task.WhenAny(uninhibited.Task, Task.Delay(bound, TestContext.Current.CancellationToken)) == uninhibited.Task ? await uninhibited.Task : null;
    }
}
