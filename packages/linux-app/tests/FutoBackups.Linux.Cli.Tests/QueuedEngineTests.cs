using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Tests;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Linux.Cli.Host;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class QueuedEngineTests
{
    [Fact]
    public async Task AQueuedBackupForwardsTheForceStopToken()
    {
        using var kill = new CancellationTokenSource();
        var inner = new FakeEngine();
        IBackupEngine engine = new QueuedEngine(inner);

        await engine.BackupAsync(EngineFixture.Config, _ => { }, null, null, TestContext.Current.CancellationToken, kill.Token);

        Assert.Equal(kill.Token, inner.Kill);
    }

    [Fact]
    public async Task ClaimingOperationsWaitInOrderWhileListingsProceed()
    {
        var cancellation = TestContext.Current.CancellationToken;
        var backup = new TaskCompletionSource<RunRecord>(TaskCreationOptions.RunContinuationsAsynchronously);
        var order = new List<string>();
        var inner = new FakeEngine
        {
            Backup = _ => backup.Task,
            Restore = () => { order.Add("restore"); return Task.FromResult<IReadOnlyList<string>>([]); },
            SetUp = () => { order.Add("setup"); return Task.FromResult<RepositorySetup>(new RepositorySetup.Ready("repo")); },
            Unlock = (_, _) => { order.Add("unlock"); return Task.FromResult(ExistingBackupUnlock.Unlocked); },
            KeyOpens = (_, _) => { order.Add("check"); return true; },
            FinishRotation = _ => { order.Add("finish"); return Task.FromResult(false); },
        };
        var engine = new QueuedEngine(inner);
        var config = EngineFixture.Config;
        var running = engine.BackupAsync(config, _ => { }, null, () => true, cancellation);
        var setup = engine.SetUpRepositoryAsync(config, false, cancellation);
        var restore = engine.RestoreAsync(config, "id", [], _ => { }, cancellation: cancellation);
        var unlock = engine.UnlockExistingRepositoryAsync("repo", EngineFixture.MasterKey, true, config, cancellation);
        var checks = engine.CheckKeyAsync(EngineFixture.MasterKey, ["repo"], config, (_, _) => { }, cancellation);
        var selection = engine.RestoreAsync(config, "id", [], "/target", _ => { }, cancellation: cancellation);
        var finish = engine.FinishPendingKeyRotationAsync(config, cancellation);

        Assert.True(engine.IsRunning);
        Assert.True(inner.Interrupted!());
        Assert.Empty(order);
        Assert.True(engine.SnapshotsAsync(config, cancellation).IsCompletedSuccessfully);

        backup.SetResult(new RunRecord());
        await Task.WhenAll(running, setup, restore, unlock, checks, selection, finish).WaitAsync(cancellation);

        Assert.Equal(["setup", "restore", "unlock", "check", "restore", "finish"], order);
        Assert.False(engine.IsRunning);
    }

    [Fact]
    public async Task ACancelledWaiterCannotLetTheNextBackupOvertakeAnActiveOne()
    {
        var cancellation = TestContext.Current.CancellationToken;
        using var source = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        var first = new TaskCompletionSource<RunRecord>(TaskCreationOptions.RunContinuationsAsynchronously);
        var inner = new FakeEngine { Backup = _ => first.Task };
        var engine = new QueuedEngine(inner);
        var config = EngineFixture.Config;
        var running = engine.BackupAsync(config, _ => { }, cancellation: cancellation);
        var abandoned = engine.BackupAsync(config, _ => { }, cancellation: source.Token);
        var next = engine.BackupAsync(config, _ => { }, cancellation: cancellation);
        source.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => abandoned.WaitAsync(TimeSpan.FromSeconds(5), cancellation));
        Assert.Single(inner.BackedUp);
        Assert.False(next.IsCompleted);

        inner.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        first.SetException(new IOException());
        await Assert.ThrowsAsync<IOException>(() => running);
        Assert.Equal(BackupStatus.Complete, (await next.WaitAsync(cancellation)).Status);
        Assert.Equal(2, inner.BackedUp.Count);
        Assert.True(engine.Idle.IsCompletedSuccessfully);
    }

    [Fact]
    public async Task AnAttachedBackupPreventsImportAndTypedKeyAdoption()
    {
        var cancellation = TestContext.Current.CancellationToken;
        var inner = new FakeEngine { Unlock = (_, _) => throw new InvalidOperationException() };
        var engine = new QueuedEngine(inner, new HashSet<string> { "attached" });
        var config = EngineFixture.Config;
        var wrong = new string('a', EngineFixture.MasterKey.Length);
        Assert.Equal(ExistingBackupUnlock.WrongKey,
            await engine.UnlockExistingRepositoryAsync("new", EngineFixture.MasterKey, false, config, cancellation));
        Assert.Equal(ExistingBackupUnlock.WrongKey,
            await engine.UnlockExistingRepositoryAsync("attached", EngineFixture.MasterKey, true, config, cancellation));
        Assert.Equal(ExistingBackupUnlock.WrongKey,
            await engine.UnlockExistingRepositoryAsync("new", wrong, true, config, cancellation));
        Assert.Throws<InvalidDataException>(() => engine.ImportMasterKey(wrong));
        engine.ImportMasterKey(EngineFixture.MasterKey);
        Assert.Empty(inner.Imports);
        inner.StoredKey = null;
        Assert.Throws<InvalidDataException>(() => engine.MasterKey());
    }

    [Fact]
    public async Task AKeyChangeIsNeverForwardedToTheSharedEngine()
    {
        var inner = new FakeEngine();
        var engine = new QueuedEngine(inner);
        await Assert.ThrowsAsync<NotSupportedException>(() => engine.ChangeMasterKeyAsync(EngineFixture.MasterKey, EngineFixture.Config, TestContext.Current.CancellationToken));
        Assert.Equal(0, inner.KeyChanges);
    }
}
