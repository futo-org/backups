using System.Collections.Concurrent;

using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.State;

public sealed class ConfigWriterTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    private static AppConfig Named(string host) => AppConfig.Defaults(host, @"C:\Users\test", DesktopPlatform.Windows);

    [Fact]
    public async Task WritingReturnsBeforeTheRecordReachesTheDisk()
    {
        var disk = new GatedDisk();
        var writer = new ConfigWriter(disk.Save, _ => { });

        try
        {
            writer.Write(Named("first"), Task.CompletedTask);

            Assert.True(disk.Saving.Wait(Limit, TestContext.Current.CancellationToken));
            Assert.Empty(disk.Saved);
            Assert.False(writer.FlushAsync().IsCompleted);
        }
        finally
        {
            disk.Open.Set();
        }

        await writer.FlushAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);
        Assert.Equal(["first"], disk.Saved);
    }

    [Fact]
    public async Task OnlyTheNewestRecordFollowsTheOneBeingWritten()
    {
        var disk = new GatedDisk();
        var writer = new ConfigWriter(disk.Save, _ => { });
        writer.Write(Named("first"), Task.CompletedTask);
        Assert.True(disk.Saving.Wait(Limit, TestContext.Current.CancellationToken));

        writer.Write(Named("second"), Task.CompletedTask);
        writer.Write(Named("third"), Task.CompletedTask);
        var flushing = writer.FlushAsync();
        disk.Open.Set();
        await flushing.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(["first", "third"], disk.Saved);
    }

    [Fact]
    public async Task AFailedWriteIsReportedAndTheNextRecordStillLands()
    {
        var disk = new GatedDisk { Fails = "first" };
        var failures = new ConcurrentQueue<Exception>();
        var writer = new ConfigWriter(disk.Save, failures.Enqueue);
        disk.Open.Set();

        writer.Write(Named("first"), Task.CompletedTask);
        await writer.FlushAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);
        writer.Write(Named("second"), Task.CompletedTask);
        await writer.FlushAsync().WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.IsType<IOException>(Assert.Single(failures));
        Assert.Equal(["second"], disk.Saved);
    }

    [Fact]
    public async Task OnlyTheNewestRecordIsSavedAfterTheOlderRecordsPrerequisite()
    {
        var disk = new GatedDisk();
        disk.Open.Set();
        var writer = new ConfigWriter(disk.Save, _ => { });
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        writer.Write(Named("first"), forgotten.Task);
        var flushing = writer.FlushAsync();
        var savedEarly = await Task.WhenAny(flushing, Task.Delay(300, TestContext.Current.CancellationToken)) == flushing;
        writer.Write(Named("second"), Task.CompletedTask);
        forgotten.SetException(new IOException("the keyring is locked"));
        await flushing.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.False(savedEarly);
        Assert.Equal(["second"], disk.Saved);
    }

    [Fact]
    public void FlushingWithNothingToWriteIsDoneAtOnce() =>
        Assert.True(new ConfigWriter(_ => throw new InvalidOperationException("nothing was written"), _ => { }).FlushAsync().IsCompleted);

    private sealed class GatedDisk
    {
        public ManualResetEventSlim Saving { get; } = new();

        public ManualResetEventSlim Open { get; } = new();

        public ConcurrentQueue<string> Saved { get; } = new();

        public string? Fails { get; init; }

        public void Save(AppConfig config)
        {
            Saving.Set();
            if (!Open.Wait(Limit, TestContext.Current.CancellationToken))
            {
                throw new TimeoutException("The test did not release the disk write.");
            }
            if (config.Host == Fails) throw new IOException("the disk is full");
            Saved.Enqueue(config.Host);
        }
    }
}
