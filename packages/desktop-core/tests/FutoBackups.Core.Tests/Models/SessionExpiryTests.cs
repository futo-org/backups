using System.ComponentModel;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Models;

public class SessionExpiryTests
{
    private static readonly Snapshot Snapshot = new("snap-1", "snap-1", DateTimeOffset.UnixEpoch, [@"C:\Users\test\Documents"], "test-pc", [], null, null, null);
    private static readonly RemoteRepository Repository = new(AppWorld.RepositoryId, "test-pc", false, "connection-1");

    [Fact]
    public async Task AStorageRefreshRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<IReadOnlyList<RemoteRepository>>();
        var calls = 0;
        world.Account.Repositories = () => ++calls switch
        {
            1 => pending.Task,
            2 => Task.FromException<IReadOnlyList<RemoteRepository>>(AppWorld.Unauthorized()),
            _ => Task.FromResult<IReadOnlyList<RemoteRepository>>([Repository]),
        };

        var staleRefresh = model.RefreshStorageAsync();
        await model.RefreshStorageAsync();
        Assert.True(model.SessionExpired);
        Assert.False(model.HasSession);

        world.Account.IssuedToken = "token-2";
        await model.StartLoginAsync();
        AssertNewSession(world, model);

        pending.SetException(AppWorld.Unauthorized());
        await staleRefresh;
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task AnEstimateStartedAfterSigningInAgainExpiresTheSessionItUsed()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<IReadOnlyList<RemoteRepository>>();
        var listing = world.Account.Repositories;
        world.Account.Repositories = () => pending.Task;
        var refreshing = model.RefreshStorageAsync();
        world.Account.Repositories = listing;
        await SignInAgainAsync(world, model);

        world.Engine.SizeFailure = AppWorld.Unauthorized();
        pending.SetResult([Repository]);
        await refreshing;
        await model.ShutDownAsync();

        AssertExpiredSession(world, model);
    }

    [Fact]
    public async Task AnAccountRefreshRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld(accountId: "user-1");
        var pending = Pending<AuthInfo>();
        var accepted = world.Account.Me;
        world.Account.Me = () => pending.Task;
        var model = world.Model();

        var starting = model.StartAsync();
        world.Account.Me = accepted;
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        await starting;
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ABackupRejectedAfterSigningInAgainKeepsTheNewSession(bool resticRejected)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<RunRecord>();
        world.Engine.Backup = _ => pending.Task;

        model.BackUpNow();
        Assert.Single(world.Engine.BackedUp);
        await SignInAgainAsync(world, model);
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());

        if (resticRejected)
        {
            pending.SetResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        }
        else
        {
            pending.SetException(AppWorld.Unauthorized());
        }

        await model.ShutDownAsync();

        AssertNewSession(world, model);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
        Assert.Equal(Text.NotificationStopped, model.Config.LastRun?.Message);
        Assert.Equal(Text.NotificationStopped, model.Completion?.Message);
    }

    [Fact]
    public async Task ABackupRecheckedAfterSigningInAgainDoesNotAskForAnotherSignIn()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var recheck = Pending<AuthInfo>();
        var accepted = world.Account.Me;
        world.Account.Me = () => recheck.Task;
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = ErrorMessage.SessionExpired });

        model.BackUpNow(scheduled: true);
        Assert.Null(model.Completion);
        Assert.Null(model.Config.ActiveRunStartedAt);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
        Assert.Equal(ErrorMessage.SessionExpired, Assert.Single(model.Config.Runs!).Message);
        world.Account.Me = accepted;
        await SignInAgainAsync(world, model);

        recheck.SetException(AppWorld.Unauthorized());
        await model.ShutDownAsync();

        AssertNewSession(world, model);
        Assert.Equal(Text.NotificationStopped, model.Completion?.Message);
        Assert.Equal(Text.NotificationStopped, model.Config.LastRun?.Message);
        Assert.StartsWith(Text.NotificationStopped, Assert.Single(world.Platform.Notices).Body);
        Assert.Equal(ErrorMessage.SessionExpired, Assert.Single(model.Config.Runs!).Message);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task ARestoreRejectedAfterSigningInAgainKeepsTheNewSession(bool resticRejected, bool incomplete)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<IReadOnlyList<string>>();
        world.Engine.Restore = () => pending.Task;

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        Assert.Single(world.Engine.FolderRestores);
        await SignInAgainAsync(world, model);
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());

        Exception rejection = resticRejected ? AppWorld.ResticRejected() : AppWorld.Unauthorized();
        pending.SetException(incomplete ? new RestoreIncompleteException(rejection, [], null) : rejection);
        await model.ShutDownAsync();

        AssertNewSession(world, model);
        Assert.Null(model.LastError);
        var run = Assert.Single(model.Config.Runs!, entry => entry.Kind == RunKind.Restore);
        Assert.Equal(incomplete ? BackupStatus.Incomplete : BackupStatus.Failed, run.Status);
        Assert.Equal(ErrorMessage.SessionExpired, run.Message);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ASnapshotRefreshRejectedAfterSigningInAgainKeepsTheNewSession(bool resticRejected)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<IReadOnlyList<Snapshot>>();
        world.Engine.PendingSnapshots.Enqueue(pending);
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new OperationCanceledException()));

        var refreshing = model.RefreshSnapshotsAsync();
        await SignInAgainAsync(world, model);
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());

        pending.SetException(resticRejected ? AppWorld.ResticRejected() : AppWorld.Unauthorized());
        await refreshing;
        await model.ShutDownAsync();

        AssertNewSession(world, model);
        Assert.Null(model.LastError);
        Assert.Null(model.SnapshotsError);
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
    }

    [Fact]
    public async Task ABackupUsesTheSessionCurrentWhenKeyRotationFinishes()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var rotation = Pending<bool>();
        world.Engine.FinishRotation = _ => rotation.Task;
        string? usedToken = null;
        world.Engine.Backup = _ =>
        {
            usedToken = world.Account.Secrets.Get(SecretKey.AccessToken);
            return Task.FromException<RunRecord>(AppWorld.Unauthorized());
        };

        model.BackUpNow();
        Assert.Empty(world.Engine.BackedUp);
        await SignInAgainAsync(world, model);

        rotation.SetResult(false);
        await model.ShutDownAsync();

        Assert.Equal("token-2", usedToken);
        AssertExpiredSession(world, model);
    }

    [Fact]
    public async Task ARestoreUsesTheSessionCurrentWhenSupportLoggingStarts()
    {
        var world = new AppWorld();
        world.Account.Me = () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1", new Dictionary<string, bool> { [AuthInfo.SupportLogStreaming] = true }));
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, true);
        var support = world.Account.PendingSupportSession = Pending<SupportSession>();
        string? usedToken = null;
        world.Engine.Restore = () =>
        {
            usedToken = world.Account.Secrets.Get(SecretKey.AccessToken);
            return Task.FromException<IReadOnlyList<string>>(AppWorld.Unauthorized());
        };

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        Assert.Empty(world.Engine.FolderRestores);
        await SignInAgainAsync(world, model);

        support.SetResult(new SupportSession("session-1", "stream-token", "https://logs.example/batches", DateTimeOffset.Now.AddHours(1)));
        await model.ShutDownAsync();

        Assert.Equal("token-2", usedToken);
        AssertExpiredSession(world, model);
    }

    [Fact]
    public async Task ARejectedSnapshotDirectoryExpiresTheCurrentSessionAndRethrows()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var rejection = AppWorld.Unauthorized();
        world.Engine.DirectoryEntries = () => Task.FromException<IReadOnlyList<SnapshotEntry>>(rejection);

        var listing = model.ListDirectoryAsync(Snapshot, Snapshot.Paths[0], TestContext.Current.CancellationToken);
        var error = await Assert.ThrowsAsync<YuccaApiException>(() => listing);
        await model.ShutDownAsync();

        Assert.Same(rejection, error);
        AssertExpiredSession(world, model);
    }

    [Fact]
    public async Task ASnapshotDirectoryRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<IReadOnlyList<SnapshotEntry>>();
        world.Engine.DirectoryEntries = () => pending.Task;

        var listing = model.ListDirectoryAsync(Snapshot, Snapshot.Paths[0], TestContext.Current.CancellationToken);
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        var error = await Assert.ThrowsAsync<YuccaApiException>(() => listing);
        Assert.Equal(ErrorMessage.SessionExpired, model.Describe(error));
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task ANewSignInRejectedBeforeItIsStoredKeepsTheExistingSession()
    {
        var world = new AppWorld(accountId: "user-1");
        var model = await world.SignedInAsync();
        world.Account.IssuedToken = "rejected-token";
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());

        await model.StartLoginAsync();
        await model.ShutDownAsync();

        Assert.IsType<LoginState.Failed>(model.Login);
        Assert.True(model.HasSession);
        Assert.False(model.SessionExpired);
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task ABackupSearchRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        var model = await world.SignedInAsync();
        var pending = Pending<IReadOnlyList<RemoteRepository>>();
        world.Engine.RepositoriesOfThisType = () => pending.Task;

        var searching = model.ShowExistingBackupsAsync();
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        Assert.Equal(ErrorMessage.SessionExpired, await searching);
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task ARepositoryUnlockRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<ExistingBackupUnlock>();
        world.Engine.Unlock = (_, _) => pending.Task;

        var unlocking = model.EnterRepositoryKeyAsync(EngineFixture.MasterKey, Repository);
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        Assert.Equal(ErrorMessage.SessionExpired, await unlocking);
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task ARepositorySetupRejectedAfterReloadingTheSignInKeepsTheNewSession()
    {
        var world = new AppWorld(withRepository: false);
        var pending = Pending<RepositorySetup>();
        world.Engine.SetUp = () => pending.Task;
        var model = world.Model();

        await model.StartAsync();
        Assert.IsType<LoginState.Finishing>(model.Login);

        world.Account.Secrets.Set(SecretKey.AccessToken, "token-2");
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([], EngineFixture.MasterKey));
        await model.StartAsync();
        AssertNewSession(world, model);

        var failed = ObserveChangeAsync(model, nameof(AppModel.Login), () => model.Login is LoginState.Failed);
        pending.SetException(AppWorld.Unauthorized());
        await failed;
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task ARecoveryKeyChangeRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<KeyRotationOutcome>();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.ChangeKey = () =>
        {
            started.SetResult();
            return pending.Task;
        };

        var changing = model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());
        await started.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        Assert.IsType<KeyChange.Failed>(await changing);
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task ARepositoryUpdateRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<RemoteRepository>();
        world.Account.UpdateReply = _ => pending.Task;

        var renaming = model.RenameRepositoryAsync("Study PC");
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        Assert.Equal(ErrorMessage.SessionExpired, await renaming);
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task AWriteOnceTicketRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var pending = Pending<Uri>();
        world.Account.TicketReply = () => pending.Task;

        var disabling = model.DisableWriteOnceAsync();
        await SignInAgainAsync(world, model);

        pending.SetException(AppWorld.Unauthorized());
        Assert.Equal(ErrorMessage.SessionExpired, await disabling);
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    [Fact]
    public async Task ALinuxBackupDeletionRejectedAfterSigningInAgainKeepsTheNewSession()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        var model = await world.SignedInAsync();
        var pending = Pending<AuthInfo>();
        var accepted = world.Account.Me;
        world.Account.Me = () => pending.Task;

        model.StartBackupDeletion();
        Assert.IsType<BackupDeletionState.Starting>(model.BackupDeletion);
        world.Account.Me = accepted;
        await SignInAgainAsync(world, model);

        var failed = ObserveChangeAsync(model, nameof(AppModel.BackupDeletion), () => model.BackupDeletion is BackupDeletionState.Failed);
        pending.SetException(AppWorld.Unauthorized());
        await failed;
        await model.ShutDownAsync();

        AssertNewSession(world, model);
    }

    private static TaskCompletionSource<T> Pending<T>() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    private static async Task ObserveChangeAsync(AppModel model, string property, Func<bool> condition)
    {
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnChange(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName == property && condition()) changed.TrySetResult();
        }

        model.PropertyChanged += OnChange;
        try
        {
            await changed.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        }
        finally
        {
            model.PropertyChanged -= OnChange;
        }
    }

    private static async Task SignInAgainAsync(AppWorld world, AppModel model)
    {
        var listing = world.Account.Repositories;
        world.Account.Repositories = () => Task.FromException<IReadOnlyList<RemoteRepository>>(AppWorld.Unauthorized());
        await model.RefreshStorageAsync();
        Assert.True(model.SessionExpired);
        Assert.False(model.HasSession);

        world.Account.Repositories = listing;
        world.Account.IssuedToken = "token-2";
        await model.StartLoginAsync();
        AssertNewSession(world, model);
    }

    private static void AssertExpiredSession(AppWorld world, AppModel model)
    {
        Assert.False(model.HasSession);
        Assert.True(model.SessionExpired);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    private static void AssertNewSession(AppWorld world, AppModel model)
    {
        Assert.True(model.HasSession);
        Assert.False(model.SessionExpired);
        Assert.Equal("token-2", world.Account.Secrets.Get(SecretKey.AccessToken));
    }
}
