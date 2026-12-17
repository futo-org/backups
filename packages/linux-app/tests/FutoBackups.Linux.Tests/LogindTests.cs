using System.IO.Pipes;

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

        var hold = await Task.Run(() => new SleepInhibitor(new Logind(client)).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

        Assert.IsType<SafeFileHandle>(hold);
        Assert.Equal(("sleep:idle", "FUTO Backups", "Backing up", "block"), fake.Request);
        Assert.False(await fake.InhibitorReleasedAsync(Brief));
        hold.Dispose();
        Assert.True(await fake.InhibitorReleasedAsync(Bound));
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
        using var hold = await Task.Run(() => new SleepInhibitor(logind).Inhibit("FUTO Backups", "Backing up"), TestContext.Current.CancellationToken).WaitAsync(Bound, TestContext.Current.CancellationToken);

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
        Assert.Equal(2, fake.Calls);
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

    private sealed class FakeLogind(FakeLogindReply reply) : IPathMethodHandler, IDisposable
    {
        private readonly Lock gate = new();
        private readonly TaskCompletionSource held = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly List<MethodContext> withheld = [];
        private readonly List<AnonymousPipeServerStream> inhibitors = [];
        private Task<int>? closed;
        private int calls;

        public (string What, string Who, string Why, string Mode)? Request { get; private set; }

        public int Calls => Volatile.Read(ref calls);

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
            Request = (reader.ReadString(), reader.ReadString(), reader.ReadString(), reader.ReadString());
            Interlocked.Increment(ref calls);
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
}
