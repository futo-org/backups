using FutoBackups.Core.State;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Linux.Cli.Host;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class BackupSetTests
{
    private sealed class Instance(string name) : IBackupInstance
    {
        public string Name { get; } = name;
        public AppConfig Config { get; } = new() { RepositoryId = name };
        public bool IsBusy { get; private set; }
        public bool Due { get; set; } = true;
        public int Ticks { get; private set; }
        public bool? Interrupted { get; private set; }
        public bool SessionExpired { get; private set; }
        public event Action? Changed;

        public void Tick()
        {
            Assert.Null(Interrupted);
            Ticks++;
            IsBusy = Due;
        }

        public void Cancel()
        {
            IsBusy = false;
            Changed?.Invoke();
        }

        public void Expire()
        {
            SessionExpired = true;
            Changed?.Invoke();
        }

        public Task ShutDownAsync(bool interrupted)
        {
            Assert.Null(Interrupted);
            Interrupted = interrupted;
            Cancel();
            return Task.CompletedTask;
        }
    }

    private sealed class World(bool scheduled = true)
    {
        private readonly Queue<Action> callbacks = [];
        public List<IReadOnlyList<Instance>> Generations { get; } = [];
        public IReadOnlyList<Instance> Current => Generations[^1];

        public async Task<BackupSet<Instance>> StartAsync(QueuedEngine? engine = null)
        {
            var set = new BackupSet<Instance>(_ =>
            {
                Generations.Add([new("alpha"), new("beta"), new("gamma")]);
                return Task.FromResult(Current);
            }, engine, callbacks.Enqueue, scheduled);
            await set.StartAsync(TestContext.Current.CancellationToken);
            return set;
        }

        public void Drain()
        {
            while (callbacks.TryDequeue(out var callback)) callback();
        }
    }

    [Fact]
    public async Task TicksStartOneDueBackupAtATimeAndResumeWithTheNextOne()
    {
        var world = new World();
        await using var set = await world.StartAsync();
        set.Tick();
        for (var run = 0; run < 6; run++)
        {
            var active = Assert.Single(world.Current, instance => instance.IsBusy);
            Assert.Same(world.Current[run % 3], active);
            set.Tick();
            Assert.Equal(run + 1, world.Current.Sum(instance => instance.Ticks));
            active.Cancel();
            world.Drain();
        }
    }

    [Fact]
    public async Task AWaitingManualOperationRunsBeforeTheNextScheduledBackup()
    {
        var world = new World();
        await using var set = await world.StartAsync();
        set.Tick();
        var cancellation = TestContext.Current.CancellationToken;
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var manual = set.ExecuteAsync(_ =>
        {
            started.SetResult();
            return finish.Task;
        }, cancellation);

        Assert.False(started.Task.IsCompleted);
        world.Current[0].Cancel();
        world.Drain();
        await started.Task.WaitAsync(cancellation);
        set.Tick();
        Assert.False(world.Current[1].IsBusy);
        finish.SetResult(true);
        Assert.True(await manual.WaitAsync(cancellation));
        world.Drain();
        Assert.True(world.Current[1].IsBusy);
    }

    [Fact]
    public async Task AOneShotNeverSchedulesWorkEvenAfterAManualOperation()
    {
        var world = new World(scheduled: false);
        await using var set = await world.StartAsync();
        set.Tick();
        Assert.Equal(3, await set.ExecuteAsync(instances => Task.FromResult(instances.Count), TestContext.Current.CancellationToken));
        world.Drain();
        Assert.All(world.Current, instance => Assert.Equal(0, instance.Ticks));
    }

    [Fact]
    public async Task ExpiryStopsTheEntireSetAndRebuildsItOnce()
    {
        var world = new World();
        await using var set = await world.StartAsync();
        var before = world.Current;
        set.Tick();
        before[1].Expire();
        before[2].Expire();
        await set.SessionSettled.WaitAsync(TestContext.Current.CancellationToken);
        Assert.Equal(2, world.Generations.Count);
        Assert.All(before, instance => Assert.False(instance.Interrupted));
        Assert.All(world.Current, instance => Assert.Null(instance.Interrupted));
        before[0].Expire();
        Assert.Equal(2, world.Generations.Count);
    }

    [Fact]
    public async Task ChangingAccountsRunsOnlyAfterAllOldModelsHaveShutDown()
    {
        var world = new World();
        await using var set = await world.StartAsync();
        var before = world.Current;
        await set.ChangeSessionAsync(() =>
        {
            Assert.Empty(set.Instances);
            Assert.All(before, instance => Assert.False(instance.Interrupted));
            return Task.CompletedTask;
        }, TestContext.Current.CancellationToken);
        Assert.Equal(2, world.Generations.Count);
        Assert.Same(world.Current, set.Instances);
    }

    [Fact]
    public async Task AFailedLoginDoesNotPoisonTheRebuiltSet()
    {
        var world = new World();
        await using var set = await world.StartAsync();
        var cancellation = TestContext.Current.CancellationToken;
        var error = new IOException();
        Assert.Same(error, await Assert.ThrowsAsync<IOException>(() => set.ChangeSessionAsync(() => throw error, cancellation)));
        Assert.True(set.SessionSettled.IsCompletedSuccessfully);
        Assert.Equal(2, world.Generations.Count);
        Assert.Same(world.Current, await set.ExecuteAsync(Task.FromResult, cancellation));
        world.Drain();
        Assert.True(world.Current[0].IsBusy);
    }

    [Fact]
    public async Task AnInterruptedShutdownStopsAllModelsAndDropsTheQueuedRun()
    {
        var world = new World();
        await using var set = await world.StartAsync();
        set.Tick();
        var waiting = set.ExecuteAsync<int>(_ => throw new InvalidOperationException(), TestContext.Current.CancellationToken);
        await set.ShutDownAsync(interrupted: true);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting);
        world.Drain();
        Assert.All(world.Current, instance => Assert.True(instance.Interrupted));
        Assert.Empty(set.Instances);
    }

    [Fact]
    public async Task AStartupEngineClaimKeepsTheSchedulerIdle()
    {
        var world = new World();
        var claim = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var engine = new QueuedEngine(new FakeEngine { FinishRotation = _ => claim.Task });
        await using var set = await world.StartAsync(engine);
        var finishing = engine.FinishPendingKeyRotationAsync(world.Current[0].Config, TestContext.Current.CancellationToken);
        set.Tick();
        Assert.All(world.Current, instance => Assert.Equal(0, instance.Ticks));
        claim.SetResult(false);
        await finishing;
        set.Tick();
        Assert.True(world.Current[0].IsBusy);
    }
}
