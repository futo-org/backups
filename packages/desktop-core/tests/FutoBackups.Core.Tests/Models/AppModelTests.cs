using System.Collections.Concurrent;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.Core.Tests.Presentation;
using FutoBackups.Core.Util;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Models;

public class AppModelTests
{
    private const string RepositoryId = AppWorld.RepositoryId;

    private static readonly AuthInfo OtherAccount = new("user-2", "Alex", "alex@example.com", "connection-2");

    private sealed class RefusingDeleteStore(ISecretStore inner, Action? onDelete = null) : ISecretStore
    {
        public string? Get(SecretKey key) => inner.Get(key);

        public void Set(SecretKey key, string value) => inner.Set(key, value);

        public void Delete(SecretKey key)
        {
            onDelete?.Invoke();
            throw new Win32Exception(5);
        }

        public string FailureMessage(Exception error) => inner.FailureMessage(error);
    }

    private sealed class FailingReadStore(ISecretStore inner) : ISecretStore
    {
        public bool Fails { get; set; } = true;

        public string? Get(SecretKey key) => Fails ? throw new Win32Exception(1312) : inner.Get(key);

        public void Set(SecretKey key, string value) => inner.Set(key, value);

        public void Delete(SecretKey key) => inner.Delete(key);

        public string FailureMessage(Exception error) => $"The secret store failed with {((Win32Exception)error).NativeErrorCode}.";
    }

    internal sealed class BackgroundStore(ISecretStore inner) : ISecretStore
    {
        private readonly ConcurrentQueue<(string Change, SynchronizationContext? Context)> changes = new();

        public Task DeletesWaitFor { get; set; } = Task.CompletedTask;

        public TaskCompletionSource DeleteAsked { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Action<SecretKey>? BeforeSet { get; set; }

        public ManualResetEventSlim MasterKeyWrites { get; } = new(true);

        public TaskCompletionSource MasterKeyWriteAsked { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public IReadOnlyCollection<(string Change, SynchronizationContext? Context)> Changes => changes;

        public string? Get(SecretKey key) => inner.Get(key);

        public void Set(SecretKey key, string value)
        {
            BeforeSet?.Invoke(key);
            if (key == SecretKey.MasterKey)
            {
                MasterKeyWriteAsked.TrySetResult();
                MasterKeyWrites.Wait(TimeSpan.FromSeconds(10));
            }

            changes.Enqueue(($"set {key}", SynchronizationContext.Current));
            inner.Set(key, value);
        }

        public Task SetAsync(SecretKey key, string value, CancellationToken cancellationToken) => Task.Run(() => Set(key, value), cancellationToken);

        public void Delete(SecretKey key)
        {
            changes.Enqueue(($"delete {key}", SynchronizationContext.Current));
            inner.Delete(key);
        }

        public Task DeleteAsync(SecretKey key) => Task.Run(async () =>
        {
            DeleteAsked.TrySetResult();
            await DeletesWaitFor;
            Delete(key);
        });

        public string FailureMessage(Exception error) => inner.FailureMessage(error);
    }

    private sealed class SlowWriteStore(ISecretStore inner, bool honoursCancellation, bool landsAnyway) : ISecretStore
    {
        public TaskCompletionSource Writing { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public bool BlocksReads { get; set; }

        public bool FailsReads { get; set; }

        public Task? HoldsCancellationUntil { get; set; }

        public ManualResetEventSlim ReadBlocked { get; } = new();

        public ManualResetEventSlim ReadsAllowed { get; } = new();

        public int Writes => Volatile.Read(ref writes);

        private int writes;

        public string? Get(SecretKey key)
        {
            if (BlocksReads)
            {
                ReadBlocked.Set();
                ReadsAllowed.Wait();
            }

            return FailsReads ? throw new Win32Exception(5) : inner.Get(key);
        }

        public void Set(SecretKey key, string value) => inner.Set(key, value);

        public async Task SetAsync(SecretKey key, string value, CancellationToken cancellationToken)
        {
            Writing.TrySetResult();
            try
            {
                await (honoursCancellation ? ReleasedAsync(cancellationToken) : Release.Task);
            }
            catch (OperationCanceledException) when (landsAnyway)
            {
                Write(key, value);
                throw;
            }

            Write(key, value);
        }

        private async Task ReleasedAsync(CancellationToken cancellationToken)
        {
            var cancelled = new TaskCompletionSource();
            cancellationToken.Register(() =>
            {
                cancelled.TrySetCanceled(cancellationToken);
                HoldsCancellationUntil?.Wait(TimeSpan.FromSeconds(10));
            });
            await await Task.WhenAny(Release.Task, cancelled.Task);
        }

        private void Write(SecretKey key, string value)
        {
            Interlocked.Increment(ref writes);
            inner.Set(key, value);
        }

        public void Delete(SecretKey key) => inner.Delete(key);

        public string FailureMessage(Exception error) => inner.FailureMessage(error);
    }

    private static readonly Snapshot Snapshot = new("snap-1", "snap-1", DateTimeOffset.Parse("2026-11-20T12:00:00Z", CultureInfo.InvariantCulture), [@"C:\Users\test\Documents"], "test-pc", [], null, null, null);

    [Fact]
    public async Task PausingOrSwitchingToManualReportsTheScheduleRightAway()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        model.SetSchedulePaused(true);
        Assert.True(world.Engine.ScheduleReports[^1].SchedulePaused);
        model.SetSchedule(Schedule.Manual);
        Assert.Equal(Schedule.Manual, world.Engine.ScheduleReports[^1].Schedule);
    }

    [Fact]
    public async Task ShuttingDownWaitsForThePendingScheduleReport()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var hold = new TaskCompletionSource();
        world.Engine.HoldScheduleReports = hold;

        model.SetSchedulePaused(true);
        var shutdown = model.ShutDownAsync();
        Assert.False(shutdown.IsCompleted);
        hold.SetResult();
        await shutdown;

        Assert.True(world.Engine.ScheduleReports[^1].SchedulePaused);
    }

    [Fact]
    public void AFirstStartOnLinuxExcludesTheLinuxDefaults()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        world.Platform.Home = "/home/test";
        File.Delete(world.ConfigFile);

        var model = world.Model();

        Assert.Equal(Exclusions.Defaults("/home/test", DesktopPlatform.Linux), model.Config.Excludes);
        Assert.Equal(DesktopPlatform.Linux.CurrentDefaultExcludesVersion, model.Config.ExcludeDefaultsVersion);
        Assert.True(model.HasAllDefaultExclusions);
        Assert.Same(DesktopPlatform.Linux, model.Desktop);
    }

    [Fact]
    public void AModelOnLinuxMatchesFolderAndExclusionCase()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        world.Platform.Home = "/home/test";
        var model = world.Model();

        model.AddFolders(["/home/test/Music", "/home/test/music", "/home/test/Music"]);

        Assert.Equal([@"C:\Users\test\Documents", "/home/test/Music", "/home/test/music"], model.Config.Folders);
        Assert.True(model.IsDefaultExclusion("/home/test/.cache"));
        Assert.False(model.IsDefaultExclusion("/home/test/.Cache"));
        Assert.Equal("~/Videos", model.ExclusionLabel("/home/test/Videos"));
    }

    [Fact]
    public void AnAddedFolderIsSavedAsTheFolderThePlatformResolvesItTo()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        world.Platform.Home = "/home/test";
        world.Platform.LinkTargets["/home/test/Music"] = "/mnt/data/Music";
        var model = world.Model();

        model.AddFolders(["/home/test/Music", "/mnt/data/Music"]);

        Assert.Equal([@"C:\Users\test\Documents", "/mnt/data/Music"], model.Config.Folders);
    }

    [Theory]
    [InlineData("windows", @"C:\Users\test", @"C:\Users\test\Documents", "documents", @"~\Documents\Old", @"C:\Users\test\Documents\Taxes")]
    [InlineData("unix", "/home/test", "/home/test/Documents", "Documents", "~/Documents/Old", "/home/test/Documents/Taxes")]
    public void AnExclusionThatWouldLeaveOutAChosenFolderIsRefused(string style, string home, string folder, string name, string inside, string insidePath)
    {
        var world = new AppWorld();
        world.Platform.Desktop = style == "windows" ? DesktopPlatform.Windows : DesktopPlatform.Linux;
        world.Platform.Home = home;
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [folder], Excludes = [] });

        Assert.Equal(Text.OverviewInFoldersToolTip, model.AddExclusionPattern("~"));
        Assert.Equal(Text.OverviewInFoldersToolTip, model.AddExclusionPattern(folder));
        Assert.Equal(Text.OverviewInFoldersToolTip, model.AddExclusionPattern(name));
        Assert.Equal(Text.OverviewInFoldersToolTip, model.AddExclusionPattern("*"));
        Assert.Null(model.LastError);
        model.AddExcludedPaths([home]);
        Assert.Equal(Text.OverviewInFoldersToolTip, model.LastError);
        model.LastError = null;
        model.AddExcludedPaths([insidePath, folder]);
        Assert.Equal(Text.OverviewInFoldersToolTip, model.LastError);
        Assert.Empty(model.Config.Excludes);

        model.LastError = null;
        Assert.Null(model.AddExclusionPattern(inside));
        model.AddExcludedPaths([insidePath]);

        Assert.Null(model.LastError);
        Assert.Equal(2, model.Config.Excludes.Count);
    }

    [Fact]
    public void RestoringTheBuiltInExclusionsLeavesOutOnesThatWouldCoverAChosenFolder()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        world.Platform.Home = "/home/test";
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = ["/home/test/Documents", "/home/test/.cache/keep"], Excludes = [] });
        Assert.False(model.HasAllDefaultExclusions);

        model.RestoreDefaultExclusions();

        Assert.DoesNotContain("/home/test/.cache", model.Config.Excludes);
        Assert.Contains("/home/test/.local/share/Trash", model.Config.Excludes);
        Assert.True(model.HasAllDefaultExclusions);
        Assert.True(Exclusions.IsExcluded("/home/test/Documents/node_modules", model.Config.Excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded("/home/test/.cache/keep", model.Config.Excludes, PathStyle.Unix));
    }

    [Fact]
    public async Task ABackupThatFailsAtOnceLeavesTheAppReadyForTheNextOne()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromException<RunRecord>(new UnauthorizedAccessException("denied"));
        var model = await world.SignedInAsync();

        model.BackUpNow();

        Assert.Null(model.Activity);
        Assert.True(model.CanBackUpNow);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
    }

    [Fact]
    public async Task ARestoreThatFailsAtOnceLeavesTheAppReadyForTheNextOne()
    {
        var world = new AppWorld();
        world.Engine.Restore = () => Task.FromException<IReadOnlyList<string>>(new UnauthorizedAccessException("denied"));
        var model = await world.SignedInAsync();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.Null(model.Activity);
        Assert.True(model.CanRestore);
        Assert.True(model.CanBackUpNow);
    }

    [Fact]
    public async Task ARestoreIsRefusedWhileTheBackupIsBeingDeleted()
    {
        var world = new AppWorld();
        var restores = 0;
        world.Engine.Restore = () =>
        {
            restores++;
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        var model = await world.SignedInAsync();
        world.Account.Me = () => new TaskCompletionSource<AuthInfo>().Task;

        model.StartBackupDeletion();
        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.False(model.CanRestore);
        Assert.Equal(0, restores);
        Assert.Equal("Another operation is running", model.BusyRefusal);
        Assert.Null(model.LastError);
    }

    [Fact]
    public async Task LinuxCancellationBeforeRemovingTheConnectionLeavesLocalDataAndTheConnectionIntact()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        using var model = await world.SignedInAsync();
        world.Platform.Posted = new();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var removed = 0;
        world.Account.DeleteConnection = _ =>
        {
            removed++;
            return Task.CompletedTask;
        };
        var idle = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.BackupDeletion) && model.BackupDeletion is BackupDeletionState.Idle)
            {
                idle.TrySetResult();
            }
        };

        model.StartBackupDeletion();
        model.CancelBackupDeletion();
        while (world.Platform.Posted.TryDequeue(out var posted)) posted();
        await idle.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        Assert.Equal(0, removed);
        Assert.True(model.SignedIn);
        Assert.True(File.Exists(world.ConfigFile));
    }

    [Fact]
    public async Task AnUnauthorizedLinuxDeletionPromptsSignInAndKeepsTheLocalBackupSettings()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        using var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));

        model.StartBackupDeletion();

        Assert.IsType<BackupDeletionState.Failed>(model.BackupDeletion);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.False(model.HasSession);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal(EngineFixture.MasterKey, world.Account.Secrets.Get(SecretKey.MasterKey));
        Assert.True(File.Exists(world.ConfigFile));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task LinuxCanClearLocalDataWhenConnectionRemovalOrItsRetryReturnsUnauthorized(bool expiresDuringRemoval)
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        using var model = await world.SignedInAsync();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var unauthorized = new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null);
        world.Account.DeleteConnection = _ => Task.FromException(expiresDuringRemoval ? unauthorized : new HttpRequestException("offline"));

        model.StartBackupDeletion();
        var first = Assert.IsType<BackupDeletionState.PcStillLinked>(model.BackupDeletion);
        Assert.NotNull(first.Detail);
        Assert.True(File.Exists(world.ConfigFile));

        if (!expiresDuringRemoval)
        {
            world.Account.Me = () => Task.FromException<AuthInfo>(unauthorized);
            model.StartBackupDeletion();
        }

        Assert.IsType<BackupDeletionState.PcStillLinked>(model.BackupDeletion);
        Assert.False(model.HasSession);
        Assert.True(await model.ResetThisPcAsync());
        Assert.False(File.Exists(world.ConfigFile));
    }

    [Fact]
    public async Task LinuxUnlinkRemovesLocalLogsAndInterruptedSettingsWrites()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        using var model = await world.SignedInAsync();
        var logs = new LocalFiles(world.ConfigFile, string.Empty).SupportLogDirectory;
        Directory.CreateDirectory(logs);
        File.WriteAllText(Path.Combine(logs, "backup.ndjson"), "mock support log");
        var interruptedWrite = world.ConfigFile + ConfigStore.TemporarySuffix;
        File.WriteAllText(interruptedWrite, "incomplete backup settings");
        var lateSaveAttempted = false;
        model.PropertyChanged += (_, args) =>
        {
            if (!lateSaveAttempted && args.PropertyName == nameof(AppModel.Config) && model.IsResetting && model.Config.RepositoryId is null)
            {
                lateSaveAttempted = true;
                model.UpdateConfig(config => config with { KeepAwake = true });
            }
        };

        Assert.True(await model.ResetThisPcAsync());

        Assert.False(Directory.Exists(logs));
        Assert.False(File.Exists(interruptedWrite));
        Assert.True(lateSaveAttempted);
        Assert.False(File.Exists(world.ConfigFile));
    }

    [Fact]
    public async Task LinuxUnlinkWaitsForSecretDeletionOffTheMainContext()
    {
        var main = new MarkedContext();
        var deletions = new List<SynchronizationContext?>();
        var world = new AppWorld(secrets => new RefusingDeleteStore(secrets, () => deletions.Add(SynchronizationContext.Current)));
        world.Platform.Desktop = DesktopPlatform.Linux;
        using var model = await world.SignedInAsync();

        await main.RunAsync(async () =>
        {
            Assert.True(await model.ResetThisPcAsync());
            Assert.Same(main, SynchronizationContext.Current);
        });

        Assert.Equal(Enum.GetValues<SecretKey>().Length, deletions.Count);
        Assert.All(deletions, context => Assert.Null(context));
        Assert.False(model.IsResetting);
        Assert.NotNull(model.ConfigLoadFailure);
    }

    [Fact]
    public async Task ARestoreIsRefusedOnceTheSessionHasExpired()
    {
        var world = new AppWorld();
        var restores = 0;
        world.Engine.Restore = () =>
        {
            restores++;
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        model.BackUpNow();
        await Task.Yield();

        model.RestoreSnapshot(Snapshot, @"C:Users	estRestored");

        Assert.False(model.CanRestore);
        Assert.Equal(0, restores);
        Assert.Equal("Not signed in", model.LastError);
        Assert.Equal("Not signed in", model.RestoreUnavailableReason);
        Assert.Null(model.BusyRefusal);
    }

    [Fact]
    public async Task BackingUpAndChangingTheRecoveryKeyAreUnavailableOnceTheSessionHasExpired()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        model.BackUpNow();
        await Task.Yield();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.False(model.CanBackUpNow);
        Assert.False(model.CanChangeRecoveryKey);
        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Platform.OwnerChecks);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task TheRecoveryKeyCannotBeChangedWhileTheBackupIsBeingDeleted()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Account.Me = () => new TaskCompletionSource<AuthInfo>().Task;

        model.StartBackupDeletion();
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.False(model.CanChangeRecoveryKey);
        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task TheRecoveryKeyCannotBeChangedWhileThisPcIsBeingReset()
    {
        var world = new AppWorld();
        var signedOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () => signedOut.Task;
        var model = await world.SignedInAsync();

        var resetting = model.ResetThisPcAsync();
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());
        signedOut.SetResult();
        await resetting;

        Assert.IsType<KeyChange.Failed>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task SigningOutWhileARecoveryKeyIsCheckedLeavesNoKeyBehind()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var verified = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Unlock = async (key, cancellation) =>
        {
            await verified.Task;
            cancellation.ThrowIfCancellationRequested();
            return ExistingBackupUnlock.Unlocked;
        };
        var model = await world.SignedInAsync();
        var importing = model.ImportRecoveryKeyAsync(EngineFixture.MasterKey);

        model.Logout();
        verified.SetResult();
        await importing;

        Assert.Null(world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task SigningOutDuringABackupDoesNotReportAnInterruptedBackupOnTheNextLaunch()
    {
        var world = new AppWorld();
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        model.Logout();
        await model.FlushConfigAsync();

        Assert.Null(new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).ActiveRunStartedAt);
        Assert.NotEqual(BackupStatus.Incomplete, world.Model().Config.LastRun?.Status);
    }

    [Fact]
    public async Task AStorageReplyFromBeforeSignOutDoesNotOfferToReplaceTheBackup()
    {
        var world = new AppWorld();
        var reply = new TaskCompletionSource<IReadOnlyList<RemoteRepository>>();
        world.Account.Repositories = () => reply.Task;
        var model = await world.SignedInAsync();

        model.Logout();
        reply.SetResult([]);
        await Task.Yield();

        Assert.False(model.MissingOnService);
    }

    [Fact]
    public async Task ABackupMissingFromTheServiceIsOfferedForReplacement()
    {
        var world = new AppWorld();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.True(model.MissingOnService);
    }

    [Fact]
    public async Task SigningOutWhenWindowsRefusesToForgetTheSignInStillSignsOutAndSaysWhatToDo()
    {
        var world = new AppWorld(secrets => new RefusingDeleteStore(secrets));
        var model = await world.SignedInAsync();

        model.Logout();

        await WaitForSignInRemovalFailureAsync(model);

        Assert.False(model.SignedIn);
        Assert.Contains("sign out again", model.LastError);
    }

    [Fact]
    public async Task AnExpiredSessionSignsOutEvenWhenWindowsRefusesToForgetTheSignIn()
    {
        var world = new AppWorld(secrets => new RefusingDeleteStore(secrets));
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();

        await model.StartAsync();

        await WaitForSignInRemovalFailureAsync(model);

        Assert.False(model.HasSession);
        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Contains("sign out again", model.LastError);
    }

    private static async Task WaitForSignInRemovalFailureAsync(AppModel model)
    {
        var reported = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void CheckError(object? sender, System.ComponentModel.PropertyChangedEventArgs args)
        {
            if (args.PropertyName == nameof(AppModel.LastError) && model.LastError == Text.ErrorCouldNotRemoveSignIn)
            {
                reported.TrySetResult();
            }
        }

        model.PropertyChanged += CheckError;
        try
        {
            if (model.LastError != Text.ErrorCouldNotRemoveSignIn)
            {
                await reported.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            }
        }
        finally
        {
            model.PropertyChanged -= CheckError;
        }
    }

    [Fact]
    public async Task SigningOutShowsSignedOutInsteadOfTheLastBackup()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { LastRun = new RunRecord { StartedAt = DateTimeOffset.Now.AddHours(-1), FinishedAt = DateTimeOffset.Now.AddHours(-1), Status = BackupStatus.Complete } });

        model.Logout();

        Assert.Equal(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task StartingWithoutAStoredSignInShowsSignedOut()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();

        await model.StartAsync();

        Assert.Equal(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task DecliningTheOwnerCheckLeavesTheKeyUnchanged()
    {
        var world = new AppWorld();
        world.Platform.Owner = OwnerCheck.Declined;
        var model = await world.SignedInAsync();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.IsType<KeyChange.Declined>(change);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task WithoutAWayToConfirmTheOwnerTheKeyStaysHidden()
    {
        var world = new AppWorld();
        world.Platform.Owner = OwnerCheck.Unavailable;
        var model = await world.SignedInAsync();

        var key = await model.RevealRecoveryKeyAsync();
        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.Null(key);
        Assert.Contains("cannot confirm your identity", model.LastError);
        Assert.Contains("cannot confirm your identity", Assert.IsType<KeyChange.Failed>(change).Message);
        Assert.Equal(0, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task AKeyChangeThatCouldNotRemoveTheOldKeySaysSo()
    {
        var world = new AppWorld();
        world.Engine.ChangeKey = () => Task.FromResult(KeyRotationOutcome.OldKeyRemovalPending);
        var model = await world.SignedInAsync();

        var change = await model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        Assert.Equal(KeyRotationOutcome.OldKeyRemovalPending, Assert.IsType<KeyChange.Changed>(change).Outcome);
    }

    [Fact]
    public async Task StartupFinishesAPendingKeyRotationAwayFromTheMainContext()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        var main = new MarkedContext();
        SynchronizationContext? rotationContext = main;
        world.Engine.FinishRotation = _ =>
        {
            rotationContext = SynchronizationContext.Current;
            world.Engine.StoredKey = EngineFixture.MasterKey;
            return Task.FromResult(true);
        };
        var model = world.Model();
        SynchronizationContext? flagContext = null;
        model.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName == nameof(AppModel.HasMasterKey))
            {
                flagContext = SynchronizationContext.Current;
            }
        };

        await main.RunAsync(model.StartAsync);

        Assert.Null(rotationContext);
        Assert.Null(world.Engine.StoredKeyReadContext);
        Assert.True(model.HasMasterKey);
        Assert.Same(main, flagContext);
    }

    [Fact]
    public async Task ResettingThisPcWhileStartupFinishesAKeyRotationLeavesNoKeyBehind()
    {
        var world = new AppWorld();
        var asked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var written = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = false;
        world.Engine.FinishRotation = async cancellation =>
        {
            asked.SetResult();
            await written.Task;
            cancelled = cancellation.IsCancellationRequested;
            world.Account.Secrets.Set(SecretKey.MasterKey, EngineFixture.MasterKey);
            return true;
        };
        var model = world.Model();
        var starting = model.StartAsync();
        await asked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        var resetting = model.ResetThisPcAsync();
        Assert.False(resetting.IsCompleted);
        written.SetResult();
        await resetting;
        await starting;

        Assert.True(cancelled);
        Assert.Null(world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task PinningAReleaseBuildToProductionForgetsTheTestServerSignIn()
    {
        var world = new AppWorld(server: new Uri("http://localhost:3020/"));
        world.Platform.AllowsServerSelection = false;
        var model = world.Model();

        await model.StartAsync();

        Assert.Equal(AppConfig.ProductionServerUrl, model.Config.ServerUrl);
        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Fact]
    public void BackgroundUpdateChecksWaitForOnboardingAndTheUsersAgreement()
    {
        var model = new AppWorld().Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });

        model.SetAutomaticUpdateChecks(true);
        Assert.False(model.AllowsBackgroundUpdateChecks);

        model.FinishOnboarding([@"C:\Users\test\Documents"], RetentionPreset.Days30, backUpNow: false);
        Assert.True(model.AllowsBackgroundUpdateChecks);

        model.SetAutomaticUpdateChecks(false);
        Assert.False(model.AllowsBackgroundUpdateChecks);
    }

    [Fact]
    public async Task ABackupStartsWithAnUploadLimitChangedWhileItWasPreparing()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var rotation = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.FinishRotation = _ => rotation.Task;
        world.Engine.Backup = _ =>
        {
            started.SetResult();
            return new TaskCompletionSource<RunRecord>().Task;
        };
        var limited = new Throttle(512 * 1024);

        model.BackUpNow();
        await model.SetThrottleAsync(_ => limited);
        rotation.SetResult(false);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(limited, Assert.Single(world.Engine.BackedUp).Throttle);
    }

    [Fact]
    public async Task ACompletedBackupWithANoteShowsTheNote()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete, Message = "Could not delete old snapshots: the backup is locked" });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.Equal("Could not delete old snapshots: the backup is locked", model.Completion?.Message);
    }

    [Fact]
    public async Task ACompletedBackupShowsItemsBackedUpNewItemsAndAmountProcessed()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete, FilesProcessed = 12, BytesProcessed = 5000, FilesNew = 3, DataAdded = 1200 });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        var message = model.Completion?.Message ?? string.Empty;
        Assert.Contains("12 items", message);
        Assert.Contains("3 new files", message);
        Assert.Contains("5 KB", message);
        Assert.Contains("1 KB added", message);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public async Task CancellingSignInWhileTheTokenIsSavedLeavesNoSessionOrTokenBehind(bool honoursCancellation, bool landsAnyway)
    {
        SlowWriteStore? store = null;
        var world = new AppWorld(inner => store = new SlowWriteStore(inner, honoursCancellation, landsAnyway));
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();

        var signingIn = model.StartLoginAsync();
        await store!.Writing.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        Assert.False(signingIn.IsCompleted);
        Assert.IsType<LoginState.Waiting>(model.Login);
        model.CancelLogin();
        store.Release.SetResult();
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.IsType<LoginState.Idle>(model.Login);
        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task ACancelledSignInWhoseTokenCannotBeRemovedSaysSoAndSigningInAgainReplacesIt()
    {
        SlowWriteStore? store = null;
        var world = new AppWorld(inner => store = new SlowWriteStore(inner, true, true));
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();
        var signingIn = model.StartLoginAsync();
        await store!.Writing.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        store.FailsReads = true;
        store.HoldsCancellationUntil = signingIn;

        model.CancelLogin();
        Assert.True(signingIn.IsCompleted);
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(new LoginState.Failed(Text.ErrorCouldNotRemoveSignIn), model.Login);
        Assert.False(model.HasSession);
        store.FailsReads = false;
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));

        store.Release.SetResult();
        await model.StartLoginAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(model.HasSession);
        Assert.NotEqual(new LoginState.Failed(Text.ErrorCouldNotRemoveSignIn), model.Login);
        Assert.Equal(2, store.Writes);
    }

    [Fact]
    public async Task SigningOutWhileTheTokenIsSavedSaysWhenTheAbandonedTokenCannotBeRemoved()
    {
        SlowWriteStore? store = null;
        var world = new AppWorld(inner => store = new SlowWriteStore(inner, true, true));
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();
        var signingIn = model.StartLoginAsync();
        await store!.Writing.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        store.FailsReads = true;
        store.HoldsCancellationUntil = signingIn;

        model.Logout();
        Assert.True(signingIn.IsCompleted);
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(new LoginState.Failed(Text.ErrorCouldNotRemoveSignIn), model.Login);
        Assert.False(model.HasSession);
        store.FailsReads = false;
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public async Task QuittingWhileTheTokenIsSavedWaitsForTheWriteAndLeavesNoTokenBehind(bool honoursCancellation, bool landsAnyway)
    {
        SlowWriteStore? store = null;
        var world = new AppWorld(inner => store = new SlowWriteStore(inner, honoursCancellation, landsAnyway));
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();
        var signingIn = model.StartLoginAsync();
        await store!.Writing.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        var quitting = model.ShutDownAsync();
        if (!honoursCancellation)
        {
            Assert.False(quitting.IsCompleted);
            store.Release.SetResult();
        }

        await quitting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal(1, store.Writes);
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task ASignInStartedWhileACancelledOneIsCleanedUpKeepsItsOwnToken()
    {
        SlowWriteStore? store = null;
        var world = new AppWorld(inner => store = new SlowWriteStore(inner, false, false));
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();
        var first = model.StartLoginAsync();
        await store!.Writing.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        store.BlocksReads = true;
        model.CancelLogin();
        store.Release.SetResult();
        Assert.True(store.ReadBlocked.Wait(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));

        var second = model.StartLoginAsync();
        Assert.Equal(1, store.Writes);
        store.BlocksReads = false;
        store.ReadsAllowed.Set();
        await first.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await second.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(2, store.Writes);
        Assert.True(model.HasSession);
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task SigningInAndOutTellsObserversWhichActionsAreAvailable()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        await model.StartAsync();
        var raised = new List<string?>();
        model.PropertyChanged += (_, args) => raised.Add(args.PropertyName);

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.True(model.SignedIn);
        Assert.Contains(nameof(AppModel.CanBackUpNow), raised);
        Assert.Contains(nameof(AppModel.CanRestore), raised);
        Assert.Contains(nameof(AppModel.CanChangeRecoveryKey), raised);
        Assert.True(model.CanBackUpNow);
        Assert.True(model.CanRestore);
        Assert.True(model.CanChangeRecoveryKey);

        raised.Clear();
        model.Logout();

        Assert.Contains(nameof(AppModel.CanBackUpNow), raised);
        Assert.Contains(nameof(AppModel.CanRestore), raised);
        Assert.Contains(nameof(AppModel.CanChangeRecoveryKey), raised);
        Assert.False(model.CanBackUpNow);
        Assert.False(model.CanRestore);
        Assert.False(model.CanChangeRecoveryKey);
    }

    [Fact]
    public async Task ResettingThisPcWhileARecoveryKeyIsCheckedLeavesNoKeyBehind()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var verified = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Unlock = async (_, _) =>
        {
            await verified.Task;
            return ExistingBackupUnlock.Unlocked;
        };
        var model = await world.SignedInAsync();
        var importing = model.ImportRecoveryKeyAsync(EngineFixture.MasterKey);

        var resetting = model.ResetThisPcAsync();
        Assert.False(resetting.IsCompleted);
        verified.SetResult();
        await resetting;

        Assert.Null(await importing);
        Assert.Null(world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task TryingAgainAfterAFailedSetupKeepsTheSignIn()
    {
        var world = new AppWorld(withRepository: false);
        var model = world.Model();
        await model.StartAsync();
        await Task.Yield();
        Assert.IsType<LoginState.Failed>(model.Login);

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.Equal(2, world.Engine.SetUps);
        Assert.True(model.HasSession);
    }

    [Fact]
    public async Task ABackupStillBeingCheckedWhenANewOneStartsDoesNotReplaceTheNewKey()
    {
        var world = new AppWorld(withRepository: false);
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([], EngineFixture.MasterKey));
        var verified = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Unlock = async (_, _) =>
        {
            await verified.Task;
            return ExistingBackupUnlock.Unlocked;
        };
        var model = world.Model();
        await model.StartAsync();
        var typed = RepositoryKeys.GenerateMasterKey();

        var choosing = model.ChooseRepositoryAsync(repository, [repository]);
        var starting = model.StartNewBackupWithKeyAsync(typed);
        Assert.False(starting.IsCompleted);
        verified.SetResult();

        Assert.Null(await choosing);
        Assert.Null(await starting);
        Assert.Equal([typed], world.Engine.Imports);
        Assert.Equal(typed, world.Account.Secrets.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task AnUnlockedBackupStoresTheKeyThatOpenedIt()
    {
        var world = new AppWorld(withRepository: false);
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        var typed = RepositoryKeys.GenerateMasterKey();
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, key) => key == typed;
        var model = world.Model();
        await model.StartAsync();
        model.ShowRecoveryKeyStep(new RecoveryKeyStep.RepositoryKey(repository, [repository], false));

        Assert.Null(await model.EnterRepositoryKeyAsync(typed, repository));

        Assert.Equal([typed], world.Engine.Imports);
        Assert.Equal(typed, world.Account.Secrets.Get(SecretKey.MasterKey));
        Assert.Equal(repository.Id, model.Config.RepositoryId);
    }

    [Fact]
    public async Task ChoosingABackupTwiceWhileTheKeyIsCheckedDoesNotReportBusy()
    {
        var world = new AppWorld(withRepository: false);
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        var model = world.Model();
        await model.StartAsync();
        await world.Engine.KeyCheckStarted.Task;

        var first = model.ChooseRepositoryAsync(repository, [repository]);
        var second = model.ChooseRepositoryAsync(repository, [repository]);
        world.Engine.KeyCheckReleased.SetResult();

        Assert.Null(await first);
        Assert.Null(await second);
    }

    [Fact]
    public async Task RemovingTheLastFolderIsRefusedWithAMessage()
    {
        var model = await new AppWorld().SignedInAsync();

        model.RemoveFolder(@"C:\Users\test\Documents");

        Assert.Equal([@"C:\Users\test\Documents"], model.Config.Folders);
        Assert.Equal("Add another folder to back up before you remove this one.", model.LastError);
    }

    [Fact]
    public async Task RemovingAFolderListedTwiceAsTheOnlyFolderIsRefused()
    {
        var model = await new AppWorld().SignedInAsync();
        model.UpdateConfig(config => config with { Folders = [@"C:\Users\test\Media", @"C:\Users\test\Media"] });

        model.RemoveFolder(@"C:\Users\test\Media");

        Assert.Equal([@"C:\Users\test\Media", @"C:\Users\test\Media"], model.Config.Folders);
        Assert.Equal(Text.FoldersKeepOne, model.LastError);
    }

    [Fact]
    public async Task ARestoreRefusedDuringABackupSaysABackupIsRunning()
    {
        var world = new AppWorld();
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.Equal("A backup is running. Wait for it to finish, then try again.", model.BusyRefusal);
        Assert.Equal("A backup is running. Wait for it to finish, then try again.", model.RestoreUnavailableReason);
        Assert.Null(model.LastError);
        model.Cancel();
    }

    [Fact]
    public async Task AScheduledBackupWaitsForItsConditionsAndRunsWhenTheyAreMet()
    {
        var world = new AppWorld();
        world.Platform.MachineNow = new MachineState(false, true, false, true, []);
        var started = 0;
        world.Engine.Backup = _ =>
        {
            started++;
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true }, ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });

        model.Tick();

        Assert.Equal(0, started);
        Assert.Equal("Waiting for power", model.NextBackupText);
        Assert.NotNull(model.Config.WaitingForConditionsSince);

        world.Platform.ChangeMachine(new MachineState(true, true, false, true, []));

        Assert.Equal(1, started);
        Assert.Null(model.Config.WaitingForConditionsSince);
        Assert.Empty(model.WaitingFor);
    }

    [Fact]
    public async Task ChangingASettingDoesNotProbeTheMachine()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.PropertyChanged += (_, _) => _ = model.AttachedUsbDevices;
        var probes = world.Platform.Probes;

        model.UpdateConfig(config => config with { SchedulePaused = true });

        Assert.Equal(probes, world.Platform.Probes);
    }

    [Fact]
    public async Task AMachineChangeShowsTheAttachedUsbDevices()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var dock = new UsbDevice(0x17EF, 0x3082, "Dock");

        world.Platform.ChangeMachine(new MachineState(true, true, false, true, [dock]));

        Assert.Equal([dock], model.AttachedUsbDevices);
    }

    [Fact]
    public async Task AMachineEventThatChangesNothingRaisesNoChange()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Platform.ChangeMachine(new MachineState(true, true, false, true, [new UsbDevice(0x17EF, 0x3082, "Dock")]));
        var changed = new List<string?>();
        model.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        world.Platform.ChangeMachine(new MachineState(true, true, false, true, [new UsbDevice(0x17EF, 0x3082, "Dock")]));

        Assert.DoesNotContain(nameof(AppModel.AttachedUsbDevices), changed);
    }

    [Fact]
    public async Task BackUpNowDoesNotWaitForConditions()
    {
        var world = new AppWorld();
        world.Platform.MachineNow = new MachineState(false, false, false, false, []);
        var started = 0;
        world.Engine.Backup = _ =>
        {
            started++;
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true, Ethernet = true } });

        model.BackUpNow();

        Assert.Equal(1, started);
    }

    [Theory]
    [InlineData(null, 1)]
    [InlineData(false, 0)]
    public async Task ABackupKeepsThePcAwakeUnlessTurnedOff(bool? keepAwake, int heldDuringBackup)
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { KeepAwake = keepAwake });

        model.BackUpNow();
        var held = world.Platform.AwakeHolds;
        finish.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Task.Yield();

        Assert.Null(model.Activity);

        Assert.Equal(heldDuringBackup, held);
        Assert.Equal(0, world.Platform.AwakeHolds);
    }

    [Fact]
    public async Task AScheduledBackupBlockedByAMissingKeyNotifiesOnceWithItsCause()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });
        Assert.True(model.IsMissingRecoveryKey);

        model.Tick();
        model.Tick();

        var notice = Assert.Single(world.Platform.Notices);
        Assert.Equal(FailureNotice.For(BackupFailureReason.MissingRecoveryKey, "futo.cloud", null, DateTimeOffset.Now).Body, notice.Body);
    }

    [Fact]
    public async Task AScheduledBackupTheServerFailsNotifiesThatTheServerHadAProblem()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = ErrorMessage.ResticText("Fatal: unexpected HTTP response (500): 500 Internal Server Error", "futo.cloud") });
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });

        model.Tick();
        await Task.Yield();

        var notice = Assert.Single(world.Platform.Notices);
        Assert.StartsWith(string.Format(CultureInfo.CurrentCulture, Text.NotificationServerProblem, model.Config.ServerName()), notice.Body);
    }

    [Fact]
    public async Task AScheduledBackupThatFindsNoServerAtTheAddressNotifiesThatTheServerHadAProblem()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = ErrorMessage.Text(new DiscoveryException(DiscoveryProblem.NotAServer, "no discovery document"), "futo.cloud") });
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });

        model.Tick();
        await Task.Yield();

        var notice = Assert.Single(world.Platform.Notices);
        Assert.StartsWith(string.Format(CultureInfo.CurrentCulture, Text.NotificationServerProblem, model.Config.ServerName()), notice.Body);
    }

    [Fact]
    public async Task AScheduledBackupThatFailsOnThisPcNotifiesThatThePcHadAProblem()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromException<RunRecord>(new UnauthorizedAccessException("denied"));
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });

        model.Tick();
        await Task.Yield();

        var notice = Assert.Single(world.Platform.Notices);
        Assert.StartsWith(Text.NotificationLocalProblem, notice.Body);
    }

    [Fact]
    public async Task ResticRejectingTheTokenSignsOutWhenTheServerRejectsTheSessionToo()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));

        model.BackUpNow();
        await Task.Yield();

        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
    }

    [Fact]
    public async Task ResticRejectingTheTokenKeepsTheSessionWhenTheServerStillAcceptsIt()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.False(model.SessionExpired);
    }

    [Fact]
    public async Task SigningInWhenThisPcsBackupIsGoneShowsItAsMissingInsteadOfForgettingIt()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var model = world.Model();
        await model.StartAsync();

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.True(model.MissingOnService);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal("This PC's backup is missing", model.Status.Title);
        Assert.Null(model.Config.AccountId);
    }

    [Fact]
    public async Task SigningBackInWithADifferentAccountIsRefusedAndKeepsThisPcsBackup()
    {
        var world = new AppWorld(accountId: "user-1");
        var revoked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () =>
        {
            revoked.TrySetResult();
            return Task.CompletedTask;
        };
        var signedInAccount = world.Account.Me;
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();
        await model.StartAsync();
        Assert.True(model.SessionExpired);
        world.Account.Me = signedInAccount;
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;

        await model.StartLoginAsync();
        await revoked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(new LoginState.Failed(Text.ErrorWrongAccount), model.Login);
        Assert.Equal(Text.ErrorWrongAccount, model.LastError);
        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.False(model.MissingOnService);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal("user-1", model.Config.AccountId);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Equal(["other-token"], world.Account.SignedOutTokens);

        world.Account.IssuedToken = "new-token";
        await model.StartLoginAsync();

        Assert.IsType<LoginState.Idle>(model.Login);
        Assert.Null(model.LastError);
        Assert.True(model.HasSession);
        Assert.Equal("new-token", world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal("user-1", model.Account?.Id);
        Assert.Equal(["other-token"], world.Account.SignedOutTokens);
    }

    [Fact]
    public async Task SigningInAfterSigningOutWithADifferentAccountDoesNotOfferANewBackup()
    {
        var world = new AppWorld(accountId: "user-1");
        var model = await world.SignedInAsync();
        model.Logout();
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.Equal(new LoginState.Failed(Text.ErrorWrongAccount), model.Login);
        Assert.False(model.HasSession);
        Assert.Null(model.Account);
        Assert.Null(model.RecoveryKeyStep);
        Assert.Equal(0, world.Engine.SetUps);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
    }

    [Fact]
    public async Task SwitchingServerAndBackStillRefusesADifferentAccountForThisPcsBackup()
    {
        var world = new AppWorld(accountId: "user-1");
        var model = await world.SignedInAsync();
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;

        model.SetServerUrl(new Uri("https://other.example/"));
        Assert.Null(model.Config.AccountId);
        await model.StartLoginAsync();
        Assert.True(model.HasSession);
        Assert.Equal("user-2", model.Account?.Id);
        model.SetServerUrl(AppConfig.ProductionServerUrl);
        Assert.Equal("user-1", model.Config.AccountId);
        await model.StartLoginAsync();

        Assert.Equal(new LoginState.Failed(Text.ErrorWrongAccount), model.Login);
        Assert.False(model.HasSession);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        await model.FlushConfigAsync();
        Assert.Equal("user-1", new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).AccountId);
    }

    [Fact]
    public async Task SigningInWithoutAStoredAccountLearnsItFromTheBackupTheServerLists()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();

        await model.StartLoginAsync();

        Assert.True(model.HasSession);
        Assert.False(model.MissingOnService);
        Assert.Equal("user-1", model.Config.AccountId);
    }

    [Fact]
    public async Task AnExistingInstallLearnsWhichAccountOwnsItsBackupWhenTheServerListsIt()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.Equal("user-1", model.Config.AccountId);
        await model.FlushConfigAsync();
        Assert.Equal("user-1", new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).AccountId);
    }

    [Fact]
    public async Task SettingUpABackupRemembersTheAccountThatOwnsIt()
    {
        var world = new AppWorld(withRepository: false);
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.Repositories = () => new TaskCompletionSource<IReadOnlyList<RemoteRepository>>().Task;
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        await model.StartAsync();

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal("user-1", model.Config.AccountId);
        await model.FlushConfigAsync();
        Assert.Equal("user-1", new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).AccountId);
    }

    [Fact]
    public async Task ContinuingABackupRemembersTheAccountThatOwnsIt()
    {
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        var world = new AppWorld(withRepository: false);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([repository]);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, _) => true;
        var model = world.Model();
        await model.StartAsync();
        world.Account.Repositories = () => new TaskCompletionSource<IReadOnlyList<RemoteRepository>>().Task;

        Assert.Null(await model.ChooseRepositoryAsync(repository, [repository]));

        Assert.Equal(repository.Id, model.Config.RepositoryId);
        Assert.Equal("user-1", model.Config.AccountId);
        await model.FlushConfigAsync();
        Assert.Equal("user-1", new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).AccountId);
    }

    [Fact]
    public async Task SigningInWithADifferentAccountRightAfterSettingUpABackupIsRefused()
    {
        var world = new AppWorld(withRepository: false);
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.Repositories = () => new TaskCompletionSource<IReadOnlyList<RemoteRepository>>().Task;
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        await model.StartAsync();
        await model.StartLoginAsync();
        await Task.Yield();
        model.Logout();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;

        await model.StartLoginAsync();

        Assert.Equal(new LoginState.Failed(Text.ErrorWrongAccount), model.Login);
        Assert.False(model.HasSession);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Equal(1, world.Engine.SetUps);
    }

    [Fact]
    public async Task SwitchingServerWhileStorageRefreshesNeverSendsTheTokenToTheNewServer()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var discovery = new TaskCompletionSource<ServerInfo>();
        world.Account.Resolve = _ => discovery.Task;
        var listings = world.Account.RepositoryListings;
        var refreshing = model.RefreshStorageAsync();

        model.SetServerUrl(new Uri("https://other.example/"));
        discovery.SetResult(new ServerInfo(new Uri("https://api.example/")));
        await refreshing;

        Assert.DoesNotContain(world.Account.Clients, client => client.Server == new Uri("https://other.example/") && client.Token is not null);
        Assert.Equal(listings, world.Account.RepositoryListings);
    }

    [Fact]
    public async Task ReconnectingAnUnconfirmedBackupDoesNotMakeAnotherAccountItsOwner()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        await model.StartAsync();

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.Equal(1, world.Engine.SetUps);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.Null(model.Config.AccountId);
    }

    [Fact]
    public async Task AListingThatAnswersAfterItsSessionEndedRecordsNoOwner()
    {
        var world = new AppWorld();
        var staleListing = new TaskCompletionSource<IReadOnlyList<RemoteRepository>>();
        world.Account.Repositories = () => staleListing.Task;
        var model = await world.SignedInAsync();
        var rejected = new TaskCompletionSource<IReadOnlyList<Snapshot>>();
        world.Engine.PendingSnapshots.Enqueue(rejected);
        var refreshing = model.RefreshSnapshotsAsync();
        rejected.SetException(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        await refreshing;
        Assert.True(model.SessionExpired);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;
        await model.StartLoginAsync();
        Assert.Equal("user-2", model.Account?.Id);

        staleListing.SetResult([new RemoteRepository(RepositoryId, "test-pc", false, "connection-1")]);
        await Task.Yield();

        Assert.Null(model.Config.AccountId);
    }

    [Fact]
    public async Task AnOwnerLookupThatAnswersWhileAnotherAccountSignsInRecordsNoOwner()
    {
        SlowWriteStore? store = null;
        var world = new AppWorld(inner => store = new SlowWriteStore(inner, false, false));
        var lookup = new TaskCompletionSource<AuthInfo>();
        var lookups = 0;
        world.Account.Me = () => ++lookups == 1 ? Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1")) : lookup.Task;
        var model = await world.SignedInAsync();
        Assert.Equal(2, lookups);
        var rejected = new TaskCompletionSource<IReadOnlyList<Snapshot>>();
        world.Engine.PendingSnapshots.Enqueue(rejected);
        var refreshing = model.RefreshSnapshotsAsync();
        rejected.SetException(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        await refreshing;
        Assert.True(model.SessionExpired);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.IssuedToken = "other-token";
        world.Account.AccountsByToken["other-token"] = OtherAccount;
        var signingIn = model.StartLoginAsync();
        await store!.Writing.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        lookup.SetResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1"));
        store.Release.SetResult();
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Null(model.Config.AccountId);
        Assert.Equal("user-2", model.Account?.Id);
    }

    [Fact]
    public async Task ASupersededSignInThatAnswersLateDoesNotNameTheOwner()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model();
        await model.StartAsync();
        var lateAnswer = new TaskCompletionSource<AuthInfo>();
        var signedInAccount = world.Account.Me;
        world.Account.Me = () => lateAnswer.Task;
        var superseded = model.StartLoginAsync();
        model.CancelLogin();
        world.Account.Me = signedInAccount;
        var listing = new TaskCompletionSource<IReadOnlyList<RemoteRepository>>();
        world.Account.Repositories = () => listing.Task;
        var current = model.StartLoginAsync();

        lateAnswer.SetResult(OtherAccount);
        await superseded;
        listing.SetResult([new RemoteRepository(RepositoryId, "test-pc", false, "connection-1")]);
        await current;

        Assert.Equal("user-1", model.Account?.Id);
        Assert.Equal("user-1", model.Config.AccountId);
    }

    [Fact]
    public async Task ChangingTheScheduleWaitsForItsNextSlotInsteadOfBackingUpAtOnce()
    {
        var world = new AppWorld();
        var started = 0;
        world.Engine.Backup = _ =>
        {
            started++;
            return Task.FromResult(new RunRecord { Status = BackupStatus.Complete });
        };
        var model = await world.SignedInAsync();
        var lastStart = DateTimeOffset.Now.AddHours(-2);
        model.UpdateConfig(config => config with { Schedule = Schedule.Manual, LastRun = new RunRecord { StartedAt = lastStart, FinishedAt = lastStart.AddMinutes(5), Status = BackupStatus.Complete } });

        model.SetSchedule(Schedule.Hourly);
        model.Tick();

        Assert.Equal(0, started);
        Assert.True(model.NextRun > DateTimeOffset.Now);
    }

    [Fact]
    public async Task NextBackupSaysWhatIsNeededInsteadOfATimeWhileSignedOutOrMissingTheKey()
    {
        var expiredWorld = new AppWorld();
        expiredWorld.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var expired = expiredWorld.Model();
        await expired.StartAsync();
        var keyWorld = new AppWorld();
        keyWorld.Engine.StoredKey = null;
        var missingKey = await keyWorld.SignedInAsync();

        Assert.False(expired.HasSession);
        Assert.Equal("Sign-in needed", expired.NextBackupText);
        Assert.True(missingKey.IsMissingRecoveryKey);
        Assert.Equal("Recovery key needed", missingKey.NextBackupText);

        expired.SetSchedulePaused(true);
        missingKey.SetSchedulePaused(true);
        Assert.Equal("Sign-in needed", expired.NextBackupText);
        Assert.Equal("Recovery key needed", missingKey.NextBackupText);
    }

    [Fact]
    public async Task CancellingWhileTheScheduleIsPausedStillNamesTheLastBackupThatFinished()
    {
        var world = new AppWorld();
        var finished = DateTimeOffset.Now.AddHours(-2);
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { StartedAt = finished.AddMinutes(-5), FinishedAt = finished, Status = BackupStatus.Complete });
        var model = await world.SignedInAsync();
        model.SetSchedulePaused(true);
        world.Engine.SnapshotList = [Snapshot with { Time = finished.AddMinutes(-4) }];
        model.BackUpNow();
        await Task.Yield();
        Assert.Equal("Scheduled backups are paused", model.Status.Title);
        Assert.Equal("Paused", model.NextBackupText);

        await CancelABackupAsync(world, model);

        Assert.Equal(BackupStatus.Cancelled, model.Config.LastRun?.Status);
        Assert.Equal("Backup cancelled", model.Status.Title);
        Assert.EndsWith($"Last backup {Format.Relative(finished, true)}.", model.Status.Subtitle);
    }

    [Fact]
    public async Task ACancelledRunNeverNamesABackupThatThisRepositoryDoesNotHave()
    {
        var world = new AppWorld();
        var finished = DateTimeOffset.Now.AddHours(-2);
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { StartedAt = finished.AddMinutes(-5), FinishedAt = finished, Status = BackupStatus.Complete });
        var model = await world.SignedInAsync();
        model.BackUpNow();
        await Task.Yield();
        world.Engine.SnapshotList = [];
        await model.RefreshSnapshotsAsync();

        await CancelABackupAsync(world, model);

        Assert.NotNull(RunHistory.LastSuccessfulBackup(model.Config.Runs));
        Assert.EndsWith(". No backup has finished yet.", model.Status.Subtitle);
    }

    [Fact]
    public async Task ACancelledFirstRunOnAContinuedBackupNamesItsNewestSnapshot()
    {
        var world = new AppWorld();
        var taken = DateTimeOffset.Now.AddDays(-3);
        world.Engine.SnapshotList = [Snapshot with { Time = taken }];
        var model = await world.SignedInAsync();

        await CancelABackupAsync(world, model);

        Assert.DoesNotContain(model.Config.Runs!, run => run.Status == BackupStatus.Complete);
        Assert.EndsWith($". Last backup {Format.Relative(taken, true)}.", model.Status.Subtitle);
    }

    [Fact]
    public async Task ACancelledRunSaysNothingAboutEarlierBackupsWhileTheSnapshotsCannotBeListed()
    {
        var world = new AppWorld();
        var listing = new TaskCompletionSource<IReadOnlyList<Snapshot>>();
        listing.SetException(new HttpRequestException("offline", null, System.Net.HttpStatusCode.ServiceUnavailable));
        world.Engine.PendingSnapshots.Enqueue(listing);
        var model = await world.SignedInAsync();
        Assert.Equal(SnapshotsLoad.Failed, model.SnapshotsLoad);

        await CancelABackupAsync(world, model);

        var cancelled = model.Config.LastRun!;
        Assert.Equal($"Stopped {Format.Relative(cancelled.FinishedAt, true)}.", model.Status.Subtitle);
    }

    private static async Task CancelABackupAsync(AppWorld world, AppModel model)
    {
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var idle = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.CanBackUpNow) && model.CanBackUpNow)
            {
                idle.TrySetResult();
            }
        };
        model.BackUpNow();
        model.Cancel();
        await idle.Task;
    }

    [Theory]
    [InlineData(ConnectionFailure.Unreachable, "Backups are offline")]
    [InlineData(ConnectionFailure.Unavailable, "Last backup failed")]
    [InlineData(ConnectionFailure.Offline, "Backups are offline")]
    public async Task AConnectionFailureUsesTheSameTitleInCompletionAndStatus(ConnectionFailure failure, string title)
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Failed, Message = failure.Message("futo.cloud") });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.Equal(title, model.Completion?.Title);
        Assert.Equal(model.Status.Title, model.Completion?.Title);
        Assert.Equal(StatusTint.Critical, model.Completion?.Tint);
    }

    [Theory]
    [InlineData(BackupStatus.Failed, "Last backup failed", StatusTint.Critical)]
    [InlineData(BackupStatus.Cancelled, "Backup cancelled", StatusTint.Neutral)]
    [InlineData(BackupStatus.Complete, "Backup complete", StatusTint.Success)]
    public async Task EveryBackupResultHasItsOwnMessage(BackupStatus status, string title, StatusTint tint)
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = status, Message = status == BackupStatus.Failed ? "Disk full" : null });
        var model = await world.SignedInAsync();

        model.BackUpNow();
        await Task.Yield();

        Assert.Equal(title, model.Completion?.Title);
        Assert.Equal(tint, model.Completion?.Tint);
    }

    [Fact]
    public async Task ABackupsCleanUpIsKeptWithItInTheHistoryAcrossARestart()
    {
        var world = new AppWorld();
        var started = DateTimeOffset.Now.AddMinutes(-6);
        var cleanUp = new CleanUpOutcome(BackupStatus.Failed, started.AddMinutes(5), started.AddMinutes(5).AddSeconds(42), "Could not delete old snapshots: Fatal: repository is locked");
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { StartedAt = started, FinishedAt = started.AddMinutes(6), Status = BackupStatus.Complete, Message = cleanUp.Message, CleanUp = cleanUp });
        var model = await world.SignedInAsync();

        var finished = FinishedAsync(model);
        model.BackUpNow();
        await finished;

        Assert.Equal(cleanUp.Message, model.Config.LastRun?.Message);
        await model.FlushConfigAsync();
        var restarted = world.Model();
        var run = Assert.Single(restarted.Config.Runs!);
        Assert.Equal(cleanUp, run.CleanUp);
        Assert.Equal(cleanUp.Message, run.Message);
        Assert.Equal([BackupStatus.Failed, BackupStatus.Warn], RunHistory.FilteredActivity(restarted.Config.Runs, null, "").Select(pair => pair.Run.Result));
        Assert.Equal(model.Status.Title, run.Title);
    }

    [Fact]
    public void ABackupInterruptedByClosingTheAppIsListedWithoutADuration()
    {
        var world = new AppWorld();
        var config = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);
        new ConfigStore(world.ConfigFile).Save(config with { ActiveRunStartedAt = DateTimeOffset.Now.AddHours(-1) });

        var run = Assert.Single(RunHistory.FilteredActivity(world.Model().Config.Runs, null, "")).Run;

        Assert.Equal(BackupStatus.Incomplete, run.Result);
        Assert.Null(run.Duration);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ASuccessfulScheduledRunPersistsSnapshotHistoryAndKeepsRoutineFallbackOutOfHistory(bool usedSnapshot)
    {
        var world = new AppWorld();
        var finished = DateTimeOffset.UnixEpoch.AddDays(1);
        var reason = usedSnapshot ? null : Text.DiskSnapshotHelperMissing;
        world.Engine.Backup = _ => Task.FromResult(new RunRecord
        {
            StartedAt = finished.AddMinutes(-1),
            FinishedAt = finished,
            Status = BackupStatus.Complete,
            DiskSnapshotFallback = reason is null ? null : new DiskSnapshotFallback(reason),
            DiskSnapshotsWorked = usedSnapshot ? new(finished, world.Engine.BackedUp[^1].Folders) : null,
        });
        var model = await world.SignedInAsync();
        var recorded = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.Completion) && model.Completion is not null)
            {
                recorded.TrySetResult();
            }
        };

        model.BackUpNow(scheduled: true);
        await recorded.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await model.FlushConfigAsync();

        var saved = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);
        Assert.Equal(usedSnapshot ? finished : null, saved.DiskSnapshotsWorked?.At);
        if (usedSnapshot)
        {
            Assert.Equal(saved.Folders, saved.DiskSnapshotsWorked?.Units);
        }
        Assert.Equal(BackupStatus.Complete, saved.LastRun?.Status);
        Assert.Equal(reason, saved.LastRun?.DiskSnapshotFallback?.Reason);
        Assert.Equal(reason, saved.LastDiskSnapshotFallback?.Reason);
        Assert.Null(saved.LastRun?.Message);
        var entry = Assert.Single(saved.Runs!);
        Assert.Equal(BackupStatus.Complete, entry.Result);
        Assert.Null(entry.Note);
        Assert.Equal(StatusTint.Success, model.Completion?.Tint);
        Assert.False(model.Status.NeedsAttention);
        Assert.Empty(world.Platform.Notices);
    }

    [Theory]
    [InlineData(BackupStatus.Failed)]
    [InlineData(BackupStatus.Cancelled)]
    [InlineData(BackupStatus.Incomplete)]
    public async Task OnlyACompletedBackupReplacesTheSavedDiskSnapshotFallback(BackupStatus inconclusive)
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        using var model = await world.SignedInAsync();
        var fallback = new DiskSnapshotFallback(Text.DiskSnapshotHelperMissing, model.Config.Folders, model.Config.Excludes);
        var store = new ConfigStore(world.ConfigFile);
        var cancellation = TestContext.Current.CancellationToken;

        async Task RunAsync(RunRecord record)
        {
            world.Engine.Backup = _ => Task.FromResult(record);
            var finished = FinishedAsync(model);
            model.BackUpNow();
            await finished.WaitAsync(TimeSpan.FromSeconds(10), cancellation);
            Assert.Same(record, model.Config.LastRun);
            await model.FlushConfigAsync();
        }

        await RunAsync(new RunRecord { Status = BackupStatus.Warn, DiskSnapshotFallback = fallback });
        Assert.Equal(fallback, model.Config.LastDiskSnapshotFallback);

        await RunAsync(new RunRecord { Status = inconclusive });
        Assert.Equal(fallback, model.Config.LastDiskSnapshotFallback);
        var saved = store.Load("test-pc", world.Platform.Home, model.Desktop);
        Assert.Null(saved.LastRun?.DiskSnapshotFallback);
        Assert.Equal(fallback.Reason, saved.LastDiskSnapshotFallback?.Reason);
        Assert.True(saved.LastDiskSnapshotFallback?.AppliesTo(saved));

        await RunAsync(new RunRecord { Status = BackupStatus.Complete, DiskSnapshotsWorked = new(DateTimeOffset.UnixEpoch, model.Config.Folders) });
        Assert.Null(model.Config.LastDiskSnapshotFallback);
        Assert.Null(store.Load("test-pc", world.Platform.Home, model.Desktop).LastDiskSnapshotFallback);
    }

    [Fact]
    public void ABackupInterruptedByClosingTheAppIsReportedAtTheNextStart()
    {
        var world = new AppWorld();
        var config = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);
        new ConfigStore(world.ConfigFile).Save(config with { ActiveRunStartedAt = DateTimeOffset.Now.AddHours(-1) });

        var model = world.Model();

        Assert.Equal("Backup interrupted", model.Completion?.Title);
    }

    [Fact]
    public async Task AStartupFailureIsSentToFutoOnlyWhenTheUserAsks()
    {
        var world = new AppWorld();
        var model = world.Model("restic.exe is missing from FUTO Backups.");
        await model.StartAsync();
        Assert.DoesNotContain(world.Account.Logs, log => log.Summary == "Bootstrap error");

        await model.SendStartupReportAsync();

        Assert.Equal(StartupReportState.Sent, model.StartupReport);
        var sent = Assert.Single(world.Account.Logs, log => log.Summary == "Bootstrap error");
        Assert.Equal(true, sent.Data["sentByUser"]);
    }

    [Fact]
    public async Task AStartupReportThatCannotBeSentSaysSo()
    {
        var world = new AppWorld();
        world.Account.FailsLogs = true;
        var model = world.Model("restic.exe is missing from FUTO Backups.");
        await model.StartAsync();

        await model.SendStartupReportAsync();

        Assert.Equal(StartupReportState.Failed, model.StartupReport);
    }

    [Fact]
    public async Task AStartupReportNeedsASignedInAccount()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var model = world.Model("restic.exe is missing from FUTO Backups.");
        await model.StartAsync();

        await model.SendStartupReportAsync();

        Assert.Equal(StartupReportState.NeedsSignIn, model.StartupReport);
    }

    [Fact]
    public async Task AStartWhereTheSecretStoreCannotReadTheSignInShowsItsFailureAndCanBeTriedAgain()
    {
        var world = new AppWorld(secrets => new FailingReadStore(secrets));
        var store = (FailingReadStore)world.Account.Secrets;
        var model = world.Model();

        await model.StartAsync();

        Assert.False(model.SessionLoaded);
        Assert.Equal("The secret store failed with 1312.", model.StartupFailure);

        store.Fails = false;
        await model.StartAsync();

        Assert.True(model.SignedIn);
        Assert.Null(model.StartupFailure);
    }

    [Fact]
    public async Task QuittingDuringARecoveryKeyChangeWaitsForTheChangeToFinish()
    {
        var world = new AppWorld();
        var rotation = new TaskCompletionSource<KeyRotationOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.ChangeKey = () => rotation.Task;
        var model = await world.SignedInAsync();
        var change = model.ChangeRecoveryKeyAsync(RepositoryKeys.GenerateMasterKey());

        var shutdown = model.ShutDownAsync();
        Assert.False(shutdown.IsCompleted);
        rotation.SetResult(KeyRotationOutcome.Complete);
        await shutdown;

        Assert.IsType<KeyChange.Changed>(await change);
    }

    [Fact]
    public async Task QuittingDuringABackupCancelsItAndRecordsTheRunBeforeFinishing()
    {
        var world = new AppWorld();
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        await model.ShutDownAsync();

        Assert.Equal(BackupStatus.Cancelled, model.Config.LastRun?.Status);
        Assert.Null(new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).ActiveRunStartedAt);
    }

    private static readonly TimeSpan Never = TimeSpan.FromHours(1);

    private static StopGraces GraceOnlyFor(string trigger, TimeSpan grace) => new(
        Cancel: trigger == "cancel" ? grace : Never,
        Quit: trigger == "quit" ? grace : Never,
        SystemShutDown: trigger == "system shut down" ? grace : Never,
        SignOut: trigger == "sign out" ? grace : Never,
        Settle: Never);

    private static Task Done(Action action)
    {
        action();
        return Task.CompletedTask;
    }

    private sealed class BackupThatEndsOnlyWhenKilled
    {
        public BackupThatEndsOnlyWhenKilled(FakeEngine engine) => engine.Backup = async cancellation =>
        {
            using (cancellation.Register(() => Requested.TrySetResult()))
            {
                try
                {
                    await Task.Delay(Timeout.Infinite, engine.Kill);
                }
                catch (OperationCanceledException)
                {
                    Killed.TrySetResult();
                }
            }

            return new RunRecord { Status = BackupStatus.Cancelled };
        };

        public TaskCompletionSource Requested { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Killed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    [Fact]
    public void ABackupGetsAMinuteToStopForTheUserHalfAMinuteForQuittingOrSigningOutAndTwentySecondsForTheSystem() =>
        Assert.Equal(
            (TimeSpan.FromSeconds(60), TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(20)),
            (StopGraces.Default.Cancel, StopGraces.Default.Quit, StopGraces.Default.SignOut, StopGraces.Default.SystemShutDown));

    [Theory]
    [InlineData("cancel")]
    [InlineData("quit")]
    [InlineData("system shut down")]
    [InlineData("sign out")]
    public async Task EachWayOfStoppingABackupGivesResticItsOwnGraceBeforeKillingIt(string trigger)
    {
        var grace = TimeSpan.FromMilliseconds(500);
        var world = new AppWorld();
        var backup = new BackupThatEndsOnlyWhenKilled(world.Engine);
        var model = await world.SignedInAsync(stopGraces: GraceOnlyFor(trigger, grace));
        model.BackUpNow();
        var clock = Stopwatch.StartNew();

        var stopping = trigger switch
        {
            "cancel" => Done(model.Cancel),
            "quit" => model.ShutDownAsync(),
            "system shut down" => model.ShutDownAsync(interrupted: true),
            _ => Done(model.Logout),
        };
        await backup.Requested.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await backup.Killed.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var killedAfter = clock.Elapsed;
        await stopping.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(killedAfter >= grace - TimeSpan.FromMilliseconds(100), $"killed after {killedAfter}");
    }

    [Theory]
    [InlineData("delete")]
    [InlineData("reset")]
    public async Task DeletingTheBackupOrResettingThisPcKillsResticAtOnce(string trigger)
    {
        var world = new AppWorld();
        var backup = new BackupThatEndsOnlyWhenKilled(world.Engine);
        var model = await world.SignedInAsync(stopGraces: GraceOnlyFor("none", Never));
        world.Account.Me = () => new TaskCompletionSource<AuthInfo>().Task;
        model.BackUpNow();

        var stopping = trigger == "delete" ? Done(model.StartBackupDeletion) : model.ResetThisPcAsync();
        await backup.Killed.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await stopping.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(backup.Requested.Task.IsCompleted);
    }

    [Fact]
    public async Task QuittingCutsShortTheGraceOfABackupTheUserAlreadyStopped()
    {
        var world = new AppWorld();
        var backup = new BackupThatEndsOnlyWhenKilled(world.Engine);
        var model = await world.SignedInAsync(stopGraces: GraceOnlyFor("quit", TimeSpan.FromMilliseconds(200)));
        model.BackUpNow();
        model.Cancel();
        await backup.Requested.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        await model.ShutDownAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(backup.Killed.Task.IsCompleted);
    }

    [Fact]
    public async Task ASystemShutDownDuringAQuitShortensTheStopToTheSystemsGrace()
    {
        var world = new AppWorld();
        var backup = new BackupThatEndsOnlyWhenKilled(world.Engine);
        var model = await world.SignedInAsync(stopGraces: GraceOnlyFor("system shut down", TimeSpan.FromMilliseconds(200)));
        model.BackUpNow();
        var quitting = model.ShutDownAsync();
        await backup.Requested.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        model.MarkShutDownInterrupted();
        await quitting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(backup.Killed.Task.IsCompleted);
    }

    [Fact]
    public async Task QuittingGivesUpOnABackupThatNeverEndsOnceTheGraceAndTheSettlingTimeHavePassed()
    {
        var world = new AppWorld();
        world.Engine.Backup = async _ =>
        {
            await new TaskCompletionSource().Task;
            return new RunRecord();
        };
        var model = await world.SignedInAsync(stopGraces: StopGraces.Default with { Quit = TimeSpan.FromMilliseconds(100), Settle = TimeSpan.FromMilliseconds(100) });
        model.BackUpNow();

        await model.ShutDownAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        model.MarkShutDownInterrupted();

        Assert.True(world.Engine.Kill.IsCancellationRequested);
    }

    [Fact]
    public async Task SigningOutRevokesTheTokenOnlyOnceTheBackupHasStopped()
    {
        var world = new AppWorld();
        var requested = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = async cancellation =>
        {
            using (cancellation.Register(() => requested.TrySetResult()))
            {
                await stopped.Task;
            }

            return new RunRecord { Status = BackupStatus.Cancelled };
        };
        var revoked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () =>
        {
            revoked.TrySetResult();
            return Task.CompletedTask;
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        model.Logout();
        await requested.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await Task.Delay(TimeSpan.FromMilliseconds(200), TestContext.Current.CancellationToken);
        Assert.Empty(world.Account.SignedOutTokens);
        stopped.SetResult();
        await revoked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(["token"], world.Account.SignedOutTokens);
    }

    [Fact]
    public async Task SigningOutStillRevokesTheTokenWhenTheBackupNeverStops()
    {
        var world = new AppWorld();
        world.Engine.Backup = async _ =>
        {
            await new TaskCompletionSource().Task;
            return new RunRecord();
        };
        var revoked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () =>
        {
            revoked.TrySetResult();
            return Task.CompletedTask;
        };
        var model = await world.SignedInAsync(stopGraces: StopGraces.Default with { SignOut = TimeSpan.FromMilliseconds(100), Settle = TimeSpan.FromMilliseconds(100) });
        model.BackUpNow();

        model.Logout();

        await revoked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        Assert.True(world.Engine.Kill.IsCancellationRequested);
    }

    [Fact]
    public async Task ABackupStoppedByTheSystemShuttingDownIsRecordedAsInterrupted()
    {
        var world = new AppWorld();
        bool? interruptedWhenCancelled = null;
        world.Engine.Backup = async cancellation =>
        {
            try
            {
                await Task.Delay(Timeout.Infinite, cancellation);
            }
            catch (OperationCanceledException)
            {
                interruptedWhenCancelled = world.Engine.Interrupted?.Invoke();
                throw;
            }

            return new RunRecord();
        };
        var model = await world.SignedInAsync();
        model.BackUpNow(scheduled: true);

        await model.ShutDownAsync(interrupted: true);

        Assert.True(interruptedWhenCancelled);
        var saved = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);
        Assert.Equal(BackupStatus.Incomplete, saved.LastRun?.Status);
        Assert.Null(saved.LastRun?.Message);
        Assert.Null(saved.ActiveRunStartedAt);
        var entry = Assert.Single(saved.Runs!);
        Assert.Equal((RunKind.Backup, BackupStatus.Incomplete, null), (entry.Kind, entry.Status, entry.Message));
        Assert.Empty(world.Platform.Notices);
        Assert.Equal(Text.StatusBackupInterrupted, model.Completion?.Title);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ResticEndingOnTheSystemsOwnSignalIsRecordedAsInterruptedWithoutAFailureNotice(bool throws)
    {
        var world = new AppWorld();
        var killed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = async _ =>
        {
            await killed.Task;
            if (throws) throw new IOException("restic-proxy closed the connection");
            return world.Engine.Interrupted?.Invoke() == true
                ? new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Incomplete }
                : new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Failed, Message = "restic was terminated by signal 15" };
        };
        var model = await world.SignedInAsync();
        model.BackUpNow(scheduled: true);
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.Activity) && model.Activity is null)
            {
                finished.TrySetResult();
            }
        };

        await Task.Run(model.MarkShutDownInterrupted, TestContext.Current.CancellationToken);
        killed.SetResult();
        await finished.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(BackupStatus.Incomplete, model.Config.LastRun?.Status);
        Assert.Null(model.Config.LastRun?.Message);
        Assert.Equal(BackupStatus.Incomplete, Assert.Single(model.Config.Runs!).Status);
        Assert.Empty(world.Platform.Notices);
        Assert.Null(model.Config.FailureNotifiedAt);
        await model.ShutDownAsync(interrupted: true);
    }

    [Fact]
    public async Task ABackupThatFinishesWhileTheSystemShutsDownKeepsItsResult()
    {
        var world = new AppWorld();
        var finishing = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = async _ =>
        {
            await finishing.Task;
            return new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Warn, Message = "could not read 1 file" };
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        var quitting = model.ShutDownAsync(interrupted: true);
        finishing.SetResult();
        await quitting;

        Assert.Equal((BackupStatus.Warn, "could not read 1 file"), (model.Config.LastRun?.Status, model.Config.LastRun?.Message));
    }

    [Fact]
    public async Task ABackupThatFailedBeforeTheSystemShutDownKeepsTheFailureTheEnginePublished()
    {
        var world = new AppWorld();
        var reported = new TaskCompletionSource<bool?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var returning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = async _ =>
        {
            var record = new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Failed, Message = "Disk full" };
            reported.SetResult(world.Engine.Interrupted?.Invoke());
            await returning.Task;
            return record;
        };
        var model = await world.SignedInAsync();
        model.BackUpNow();

        var interruptedWhenReported = await reported.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var quitting = model.ShutDownAsync(interrupted: true);
        returning.SetResult();
        await quitting;

        Assert.False(interruptedWhenReported);
        Assert.Equal((BackupStatus.Failed, "Disk full"), (model.Config.LastRun?.Status, model.Config.LastRun?.Message));
        var entry = Assert.Single(model.Config.Runs!);
        Assert.Equal((BackupStatus.Failed, "Disk full"), (entry.Status, entry.Message));
    }

    [Fact]
    public async Task NoBackupStartsOnceAnInterruptedShutDownHasBegun()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        model.BeginShutDown(interrupted: true);
        model.BackUpNow();
        model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });
        model.Tick();

        Assert.Null(model.Activity);
        Assert.False(model.CanBackUpNow);
        Assert.Null(model.Config.ActiveRunStartedAt);
    }

    [Fact]
    public async Task NoBackupStartsOnceQuittingHasBegun()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        await model.ShutDownAsync();
        model.BackUpNow();

        Assert.Null(model.Activity);
        Assert.False(model.CanBackUpNow);
    }

    [Fact]
    public async Task AWrongKeyIsCheckedAgainstEveryListedBackup()
    {
        var typed = RepositoryKeys.GenerateMasterKey();
        var desktop = new RemoteRepository("repo-a", "test-pc", false, "connection-1");
        var laptop = new RemoteRepository("repo-b", "laptop", false, "connection-1");
        var world = new AppWorld(withRepository: false);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([desktop, laptop], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (id, key) => key == typed && id == laptop.Id;
        var model = world.Model();
        await model.StartAsync();
        model.ShowRecoveryKeyStep(new RecoveryKeyStep.RepositoryKey(desktop, [desktop, laptop], false));

        var error = await model.EnterRepositoryKeyAsync(typed, desktop);
        await world.Engine.KeyChecksDone.Task;

        Assert.Equal("That key does not open test-pc.", error);
        Assert.Equal(StoredKeyCheck.DoesNotOpen, model.EnteredKeyChecks[desktop.Id]);
        Assert.Equal(StoredKeyCheck.Opens, model.EnteredKeyChecks[laptop.Id]);
        Assert.Null(model.Config.RepositoryId);
    }

    [Fact]
    public async Task ReconnectingToABackupBringsBackTheFoldersItBackedUp()
    {
        var kept = Directory.CreateTempSubdirectory("futo-kept-").FullName;
        var gone = Path.Combine(Path.GetTempPath(), "futo-gone-" + Guid.NewGuid());
        var repository = new RemoteRepository("repo-2", "test-pc", false, "connection-1");
        var world = new AppWorld(withRepository: false);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, _) => true;
        world.Engine.SnapshotList = [new Snapshot("s1", "s1", DateTimeOffset.Now, [kept, gone], "test-pc", [], null, null, null)];
        var model = world.Model();
        await model.StartAsync();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });

        Assert.Null(await model.ChooseRepositoryAsync(repository, [repository]));

        Assert.Equal(repository.Id, model.Config.RepositoryId);
        Assert.Equal<string>([kept], model.Config.Folders);
        Assert.False(model.NeedsOnboarding);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheNewestSnapshotListIsKeptWhicheverRefreshFinishesLast(bool newestFinishesFirst)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (older, newer) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(older);
        world.Engine.PendingSnapshots.Enqueue(newer);
        IReadOnlyList<Snapshot> beforeBackup = [Snapshot];
        IReadOnlyList<Snapshot> afterBackup = [Snapshot with { Id = "snap-2", ShortId = "snap-2" }, Snapshot];

        var first = model.RefreshSnapshotsAsync();
        var second = model.RefreshSnapshotsAsync();
        if (newestFinishesFirst)
        {
            newer.SetResult(afterBackup);
            await second;
            older.SetResult(beforeBackup);
            await first;
        }
        else
        {
            older.SetResult(beforeBackup);
            await first;
            Assert.Equal(SnapshotsLoad.Loading, model.SnapshotsLoad);
            newer.SetResult(afterBackup);
            await second;
        }

        Assert.Equal(afterBackup, model.Snapshots);
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
    }

    [Fact]
    public async Task AnOlderRefreshThatFailsAfterANewerOneSucceededChangesNothing()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (older, newer) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(older);
        world.Engine.PendingSnapshots.Enqueue(newer);

        var first = model.RefreshSnapshotsAsync();
        var second = model.RefreshSnapshotsAsync();
        newer.SetResult([Snapshot]);
        await second;
        older.SetException(new UnauthorizedAccessException("denied"));
        await first;

        Assert.Equal([Snapshot], model.Snapshots);
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
        Assert.Null(model.SnapshotsError);
        Assert.Null(model.LastError);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ACancelledNewestRefreshKeepsWhatAnOlderOneFound(bool olderFinishesFirst)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (older, newer) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(older);
        world.Engine.PendingSnapshots.Enqueue(newer);

        var first = model.RefreshSnapshotsAsync();
        var second = model.RefreshSnapshotsAsync();
        if (olderFinishesFirst)
        {
            older.SetResult([Snapshot]);
            await first;
            newer.SetException(new OperationCanceledException());
            await second;
        }
        else
        {
            newer.SetException(new OperationCanceledException());
            await second;
            Assert.Equal(SnapshotsLoad.Loading, model.SnapshotsLoad);
            older.SetResult([Snapshot]);
            await first;
        }

        Assert.Equal([Snapshot], model.Snapshots);
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AnOlderFailureIsShownWhenTheNewestRefreshIsCancelled(bool olderFinishesFirst)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (older, newer) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(older);
        world.Engine.PendingSnapshots.Enqueue(newer);

        var first = model.RefreshSnapshotsAsync();
        var second = model.RefreshSnapshotsAsync();
        if (olderFinishesFirst)
        {
            older.SetException(new UnauthorizedAccessException("denied"));
            await first;
            Assert.Equal(SnapshotsLoad.Loading, model.SnapshotsLoad);
            newer.SetException(new OperationCanceledException());
            await second;
        }
        else
        {
            newer.SetException(new OperationCanceledException());
            await second;
            older.SetException(new UnauthorizedAccessException("denied"));
            await first;
        }

        Assert.Equal(SnapshotsLoad.Failed, model.SnapshotsLoad);
        Assert.NotNull(model.SnapshotsError);
    }

    [Fact]
    public async Task AnOlderRefreshRejectedAfterANewerOneSucceededLeavesTheSessionAlone()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (older, newer) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(older);
        world.Engine.PendingSnapshots.Enqueue(newer);

        var first = model.RefreshSnapshotsAsync();
        var second = model.RefreshSnapshotsAsync();
        newer.SetResult([Snapshot]);
        await second;
        older.SetException(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        await first;

        Assert.True(model.HasSession);
        Assert.False(model.SessionExpired);
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
    }

    [Fact]
    public async Task ASessionRejectedWhileListingBackupsShowsOnlyTheSignedOutState()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.Unauthorized()));

        await model.RefreshSnapshotsAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Equal(SnapshotsLoad.Failed, model.SnapshotsLoad);
        Assert.Null(model.LastError);
    }

    [Fact]
    public async Task ASessionRejectedWhileListingBackupsStillSaysWhenTheSignInCouldNotBeRemoved()
    {
        var world = new AppWorld(secrets => new RefusingDeleteStore(secrets));
        var model = await world.SignedInAsync();
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.Unauthorized()));

        await model.RefreshSnapshotsAsync();

        await WaitForSignInRemovalFailureAsync(model);

        Assert.False(model.HasSession);
        Assert.Equal(Text.ErrorCouldNotRemoveSignIn, model.LastError);
    }

    [Fact]
    public async Task ASessionRejectedAfterAFailedListingClearsTheEarlierError()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new HttpRequestException("offline")));
        await model.RefreshSnapshotsAsync();
        Assert.NotNull(model.LastError);
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.Unauthorized()));

        await model.RefreshSnapshotsAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Null(model.LastError);
    }

    [Fact]
    public async Task ASessionRejectedAfterAFailedListingStillSaysWhenTheSignInCouldNotBeRemoved()
    {
        var world = new AppWorld(secrets => new RefusingDeleteStore(secrets));
        var model = await world.SignedInAsync();
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new HttpRequestException("offline")));
        await model.RefreshSnapshotsAsync();
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.Unauthorized()));

        await model.RefreshSnapshotsAsync();

        await WaitForSignInRemovalFailureAsync(model);

        Assert.False(model.HasSession);
        Assert.Equal(Text.ErrorCouldNotRemoveSignIn, model.LastError);
    }

    [Fact]
    public async Task AListingTheBackupServerRefusesShowsOnlyTheSignedOutStateWhenTheAccountIsRejected()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.ResticRejected()));

        await model.RefreshSnapshotsAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Equal(SnapshotsLoad.Failed, model.SnapshotsLoad);
        Assert.Null(model.LastError);
    }

    [Fact]
    public async Task AListingTheBackupServerRefusesKeepsTheSessionWhileTheAccountIsAccepted()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.ResticRejected()));

        await model.RefreshSnapshotsAsync();

        Assert.True(model.HasSession);
        Assert.False(model.SessionExpired);
        Assert.Equal(ErrorMessage.SessionExpired, model.LastError);
    }

    [Fact]
    public async Task StartingWithAnExpiredSessionShowsOnlyTheSignedOutStateWithoutListingBackups()
    {
        var world = new AppWorld();
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new EngineException(EngineError.NotLoggedIn)));
        var model = world.Model();

        await model.StartAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Null(model.LastError);
        Assert.Single(world.Engine.PendingSnapshots);
    }

    [Fact]
    public async Task ABackupThatFindsTheSessionRevokedShowsOnlyTheSignedOutState()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Failed, Message = "Fatal: unexpected HTTP response (401): 401 Unauthorized" });
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new EngineException(EngineError.NotLoggedIn)));

        model.BackUpNow();
        await Task.Yield();

        Assert.True(model.SessionExpired);
        Assert.Empty(world.Engine.PendingSnapshots);
        Assert.Null(model.LastError);
    }

    [Fact]
    public async Task ARestoreThatEndsTheSessionShowsOnlyTheSignedOutStateAndKeepsItsFailureInHistory()
    {
        var world = new AppWorld();
        world.Engine.Restore = () => Task.FromException<IReadOnlyList<string>>(AppWorld.Unauthorized());
        var model = await world.SignedInAsync();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.Null(model.Activity);
        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Null(model.LastError);
        var run = Assert.Single(model.Config.Runs!, entry => entry.Kind == RunKind.Restore);
        Assert.Equal(BackupStatus.Failed, run.Status);
        Assert.Equal(ErrorMessage.SessionExpired, run.Message);
    }

    [Theory]
    [InlineData(true, BackupStatus.Incomplete)]
    [InlineData(false, BackupStatus.Failed)]
    public async Task ARestoreTheBackupServerRefusesShowsOnlyTheSignedOutStateWhenTheAccountIsRejected(bool stoppedPartWay, BackupStatus status)
    {
        var world = new AppWorld();
        Exception refused = stoppedPartWay ? new RestoreIncompleteException(AppWorld.ResticRejected(), [], null) : AppWorld.ResticRejected();
        world.Engine.Restore = () => Task.FromException<IReadOnlyList<string>>(refused);
        var model = await world.SignedInAsync();
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        await Task.Yield();

        Assert.Null(model.Activity);
        Assert.True(model.SessionExpired);
        Assert.Equal(StatusAction.SignIn, model.Status.Action);
        Assert.Null(model.LastError);
        var run = Assert.Single(model.Config.Runs!, entry => entry.Kind == RunKind.Restore);
        Assert.Equal(status, run.Status);
        Assert.Equal(ErrorMessage.SessionExpired, run.Message);
    }

    [Fact]
    public async Task ARefreshThatFailsWhileTheListIsBeingShownKeepsItsError()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (outer, inner) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        inner.SetException(new UnauthorizedAccessException("denied"));
        world.Engine.PendingSnapshots.Enqueue(outer);
        world.Engine.PendingSnapshots.Enqueue(inner);
        Task? nested = null;
        void Started(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName == nameof(AppModel.Snapshots) && nested is null)
            {
                nested = model.RefreshSnapshotsAsync();
            }
        }

        model.PropertyChanged += Started;
        var first = model.RefreshSnapshotsAsync();
        outer.SetResult([Snapshot]);
        await first;
        model.PropertyChanged -= Started;
        await nested!;

        Assert.Equal(SnapshotsLoad.Failed, model.SnapshotsLoad);
        Assert.NotNull(model.SnapshotsError);
        Assert.Equal(model.SnapshotsError, model.LastError);
    }

    [Fact]
    public async Task ARefreshStartedWhileTheListIsBeingShownKeepsTheListLoadingUntilItFinishes()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (outer, inner) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(outer);
        world.Engine.PendingSnapshots.Enqueue(inner);
        IReadOnlyList<Snapshot> newest = [Snapshot with { Id = "snap-2", ShortId = "snap-2" }, Snapshot];
        Task? nested = null;
        void Started(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName == nameof(AppModel.Snapshots) && nested is null)
            {
                nested = model.RefreshSnapshotsAsync();
            }
        }

        model.PropertyChanged += Started;
        var first = model.RefreshSnapshotsAsync();
        outer.SetResult([Snapshot]);
        await first;
        model.PropertyChanged -= Started;

        Assert.NotNull(nested);
        Assert.Equal(SnapshotsLoad.Loading, model.SnapshotsLoad);
        inner.SetResult(newest);
        await nested;
        Assert.Equal(newest, model.Snapshots);
        Assert.Equal(SnapshotsLoad.Loaded, model.SnapshotsLoad);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ARefreshStillRunningForAnOlderListDoesNotKeepTheNewerOneLoading(bool newerFails)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var (older, newer) = (new TaskCompletionSource<IReadOnlyList<Snapshot>>(), new TaskCompletionSource<IReadOnlyList<Snapshot>>());
        world.Engine.PendingSnapshots.Enqueue(older);
        world.Engine.PendingSnapshots.Enqueue(newer);
        var settled = newerFails ? SnapshotsLoad.Failed : SnapshotsLoad.Loaded;

        var first = model.RefreshSnapshotsAsync();
        var second = model.RefreshSnapshotsAsync();
        if (newerFails)
        {
            newer.SetException(new UnauthorizedAccessException("denied"));
        }
        else
        {
            newer.SetResult([]);
        }

        await second;
        Assert.Equal(settled, model.SnapshotsLoad);
        older.SetResult([Snapshot]);
        await first;

        Assert.Equal(settled, model.SnapshotsLoad);
        Assert.Empty(model.Snapshots);
    }

    [Fact]
    public async Task WithoutAServerMeasurementTheStorageIsAnEstimateMadeOnThisPc()
    {
        var world = new AppWorld();
        world.Engine.LocalSize = 5_000_000_000;
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.Equal(5_000_000_000, model.RepositorySize);
        Assert.True(model.RepositorySizeEstimated);
    }

    [Fact]
    public async Task TheServerMeasurementIsShownWhenThereIsOne()
    {
        var world = new AppWorld();
        world.Engine.LocalSize = 5_000_000_000;
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(RepositoryId, "test-pc", false, "connection-1", SizeBytes: 7_000_000_000)]);
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.Equal(7_000_000_000, model.RepositorySize);
        Assert.False(model.RepositorySizeEstimated);
    }

    [Fact]
    public async Task TheAutomaticConnectionCountFollowsThisRepositorysStorageCluster()
    {
        var world = new AppWorld();
        world.Account.Server = new ServerInfo(new Uri("https://api.example/"), 16, "16")
        {
            Sites = [new ServerSite("father", new ServerConfigOverrides(ConnectionsMath: "6"), [new ServerCluster("ceph-2", new ServerConfigOverrides(ConnectionsMath: "3"))])],
        };
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(RepositoryId, "test-pc", false, "connection-1", SiteCode: "father", StorageClusterCode: "ceph-2")]);
        var model = await world.SignedInAsync();

        await model.RefreshStorageAsync();

        Assert.Equal(3, model.AutomaticConnections);
    }

    [Fact]
    public async Task AnEmptyBackupNameIsRejected()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        Assert.Equal("Enter a backup name.", await model.RenameRepositoryAsync("   "));
        Assert.Empty(world.Account.Updates);
    }

    [Fact]
    public async Task RenamingSendsTheTrimmedNameToTheService()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        Assert.Null(await model.RenameRepositoryAsync("  Study PC "));

        Assert.Equal(("Study PC", (bool?)null), Assert.Single(world.Account.Updates));
        Assert.Equal("Study PC", model.ThisRepository?.Name);
    }

    [Fact]
    public async Task WriteOnceIsTurnedOnDirectlyButTurningItOffGoesThroughTheBrowser()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        Assert.Null(await model.EnableWriteOnceAsync());
        Assert.True(model.Config.IsWriteOnce);
        Assert.Equal((null, (bool?)true), Assert.Single(world.Account.Updates));

        Assert.Null(await model.DisableWriteOnceAsync());
        Assert.Equal(("repository.disable-worm", RepositoryId), Assert.Single(world.Account.Tickets));
        Assert.True(model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task WriteOnceStaysOnWhenTheApprovalPageDoesNotOpen()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        Assert.Null(await model.EnableWriteOnceAsync());
        world.Platform.Opens = false;

        Assert.Equal(Text.SettingsWriteOnceNotOpened, await model.DisableWriteOnceAsync());

        Assert.Equal(new Uri("https://futo.cloud/ticket"), Assert.Single(world.Platform.Opened));
        Assert.False(model.WaitingForWriteOnceOff);
        Assert.True(model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task RetentionCannotChangeWhileTheBackupIsWriteOnce()
    {
        var model = await new AppWorld().SignedInAsync();
        Assert.Null(await model.EnableWriteOnceAsync());
        var before = model.Config.SnapshotRetention;

        await model.SetRetentionAsync(RetentionPreset.Days15.Retention());

        Assert.Equal(before, model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task FinishingOnboardingOnAWriteOnceBackupKeepsEverySnapshot()
    {
        var model = await new AppWorld().SignedInAsync();
        model.UpdateConfig(config => config with { WriteOnce = true, OnboardingCompletedAt = null });

        model.FinishOnboarding([@"C:\Users\test\Documents"], RetentionPreset.Days15, false);

        Assert.False(model.NeedsOnboarding);
        Assert.Equal(SnapshotRetention.KeepAll, model.Config.SnapshotRetention);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ContinuingABackupTakesWriteOnceFromTheService(bool worm)
    {
        var world = new AppWorld(withRepository: false);
        var repository = new RemoteRepository("repo-2", "test-pc", worm, "connection-1");
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, _) => true;
        var model = world.Model();
        model.UpdateConfig(config => config with { WriteOnce = !worm });
        await model.StartAsync();

        Assert.Null(await model.ChooseRepositoryAsync(repository, [repository]));

        Assert.Equal(repository.Id, model.Config.RepositoryId);
        Assert.Equal(worm, model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task ANewBackupIsNotWriteOnce()
    {
        var world = new AppWorld(withRepository: false);
        world.Account.Repositories = () => new TaskCompletionSource<IReadOnlyList<RemoteRepository>>().Task;
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        model.UpdateConfig(config => config with { WriteOnce = true });

        await model.StartAsync();
        await Task.Yield();

        Assert.True(model.SignedIn);
        Assert.Equal(RepositoryId, model.Config.RepositoryId);
        Assert.False(model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task SigningInAgainTakesWriteOnceFromTheServiceAndKeepsIt()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        var listings = 0;
        world.Account.Repositories = () => listings++ == 0
            ? Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(RepositoryId, "test-pc", true, "connection-1")])
            : new TaskCompletionSource<IReadOnlyList<RemoteRepository>>().Task;
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        var model = world.Model();
        await model.StartAsync();

        await model.StartLoginAsync();
        await Task.Yield();

        Assert.True(model.SignedIn);
        Assert.True(model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task AReplacementBackupIsNotWriteOnce()
    {
        var world = new AppWorld();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        var model = await world.SignedInAsync();
        await model.RefreshStorageAsync();
        Assert.True(model.MissingOnService);
        model.UpdateConfig(config => config with { WriteOnce = true });
        var setUp = new TaskCompletionSource<RepositorySetup>();
        world.Engine.SetUp = () => setUp.Task;

        model.StartReplacementBackup();

        Assert.Null(model.Config.RepositoryId);
        Assert.False(model.Config.IsWriteOnce);
        setUp.SetResult(new RepositorySetup.Ready("repo-2"));
        await Task.Yield();
        Assert.Equal("repo-2", model.Config.RepositoryId);
        Assert.False(model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task AWriteOnceReplyFromBeforeSwitchingServerChangesNothing()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var shown = model.ThisRepository;
        var reply = new TaskCompletionSource<RemoteRepository>();
        world.Account.UpdateReply = _ => reply.Task;

        var enabling = model.EnableWriteOnceAsync();
        model.SetServerUrl(new Uri("https://other.example/"));
        reply.SetResult(new RemoteRepository(RepositoryId, "test-pc", true, "connection-1"));

        Assert.Equal("Not signed in", await enabling);
        Assert.False(model.Config.IsWriteOnce);
        Assert.Same(shown, model.ThisRepository);
    }

    private static Task FinishedAsync(AppModel model)
    {
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, _) =>
        {
            if (model.Completion is not null && model.Activity is null)
            {
                finished.TrySetResult();
            }
        };
        return finished.Task;
    }

    [Fact]
    public async Task SupportModeRecordsTheRunLocallyWithFileNamesHiddenAndUsesUpOneRun()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.SetSupportMode(2, false, false);

        var finished = FinishedAsync(model);
        model.BackUpNow();
        await finished;

        var entry = model.Config.Runs![0];
        Assert.NotNull(entry.SupportLog);
        Assert.Null(entry.SupportCode);
        var log = await File.ReadAllTextAsync(entry.SupportLog, TestContext.Current.CancellationToken);
        Assert.Contains("<path:", log);
        Assert.DoesNotContain("taxes", log);
        Assert.Equal(1, model.Config.SupportModeRunsRemaining);
    }

    [Fact]
    public async Task SupportModeSendsTheRunToFutoAndGivesASupportCodeWhenTheUserAgrees()
    {
        var world = new AppWorld();
        world.Account.Me = StreamingAccount;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, true);

        var finished = FinishedAsync(model);
        model.BackUpNow();
        await finished;

        Assert.Equal("session-1", model.Config.Runs![0].SupportCode);
        Assert.Contains("taxes.pdf", string.Concat(world.Account.SupportBatches));
        Assert.Null(model.Config.SupportModeRunsRemaining);
    }

    [Fact]
    public async Task ARunningRestoreShowsWhenItStartedAndRecordsThatTime()
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<IReadOnlyList<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Restore = () => finish.Task;
        var model = await world.SignedInAsync();
        var finished = new TaskCompletionSource();
        model.PropertyChanged += (_, _) =>
        {
            if (model.RestoreStartedAt is null && model.Config.Runs is [{ Kind: RunKind.Restore }, ..])
            {
                finished.TrySetResult();
            }
        };

        model.RestoreSnapshot(Snapshot, @"C:Users	estRestored");
        var started = model.RestoreStartedAt;
        finish.SetResult([]);
        await finished.Task.WaitAsync(TestContext.Current.CancellationToken);

        Assert.NotNull(started);
        Assert.Equal(started, model.Config.Runs![0].StartedAt);
    }

    [Fact]
    public async Task SupportModeRecordsARestoreWithoutUsingUpABackupRun()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, false, false);
        var recorded = new TaskCompletionSource();
        model.PropertyChanged += (_, _) =>
        {
            if (model.Config.Runs is [{ Kind: RunKind.Restore }, ..])
            {
                recorded.TrySetResult();
            }
        };

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        await recorded.Task;

        var entry = model.Config.Runs![0];
        Assert.NotNull(entry.SupportLog);
        Assert.Null(entry.SupportCode);
        var log = await File.ReadAllTextAsync(entry.SupportLog, TestContext.Current.CancellationToken);
        Assert.Contains("<path:", log);
        Assert.DoesNotContain("taxes", log);
        Assert.Equal(1, model.Config.SupportModeRunsRemaining);
    }

    [Theory]
    [InlineData(RunKind.Backup)]
    [InlineData(RunKind.Restore)]
    public async Task SupportModeIncludesDiagnosticLinesInTheLogAndUpload(RunKind kind)
    {
        var world = new AppWorld();
        const string source = "tank/clients/private-project";
        var diagnostics = new TestDiagnostics((context, _) =>
        {
            var mount = context.PathRedactor?.OpaquePlaceholder(source) ?? source;
            return Task.FromResult<IReadOnlyList<string>>(
                ["[System]", "Folder 1: /home/test/private-folder", $"Folder 1 mount source: {mount}", "[Helper log]"]);
        });
        world.Platform.Diagnostics = diagnostics;
        world.Account.Me = StreamingAccount;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, false);

        await RunDiagnosticJobAsync(model, kind);
        await model.ShutDownAsync();

        var entry = model.Config.Runs![0];
        var log = await File.ReadAllLinesAsync(entry.SupportLog!, TestContext.Current.CancellationToken);
        var report = log.Where(line => line.Contains("\"stream\":\"diagnostics\",\"command\":\"report\"", StringComparison.Ordinal)).ToArray();
        Assert.Collection(report, line => Assert.Contains("[System]", line),
            line => Assert.Contains("Folder 1: <path:", line),
            line => Assert.Contains("Folder 1 mount source: <path:", line), line => Assert.Contains("[Helper log]", line));
        Assert.DoesNotContain("private-folder", string.Concat(log));
        Assert.DoesNotContain(source, string.Concat(log));
        var uploaded = string.Concat(world.Account.SupportBatches);
        Assert.Contains("[Helper log]", uploaded);
        Assert.Contains("Folder 1 mount source: <path:", uploaded);
        Assert.DoesNotContain(source, uploaded);
        Assert.Equal(BackupStatus.Complete, diagnostics.Context?.LastRun?.Status);
        Assert.Equal(1, diagnostics.Calls);
    }

    [Theory]
    [InlineData(RunKind.Backup)]
    [InlineData(RunKind.Restore)]
    public async Task AJobWithoutSupportModeDoesNotRequestDiagnostics(RunKind kind)
    {
        var world = new AppWorld();
        var diagnostics = new TestDiagnostics(_ => Task.FromResult<IReadOnlyList<string>>(["unexpected"]));
        world.Platform.Diagnostics = diagnostics;
        var model = await world.SignedInAsync();

        await RunDiagnosticJobAsync(model, kind);
        await model.ShutDownAsync();

        Assert.Null(model.Config.Runs![0].SupportLog);
        Assert.Equal(0, diagnostics.Calls);
    }

    [Fact]
    public async Task ManualDiagnosticsUseTheSupportPathPreference()
    {
        var world = new AppWorld();
        world.Platform.Diagnostics = new TestDiagnostics(_ => Task.FromResult<IReadOnlyList<string>>(["Folder 1: /home/test/private-folder"]));
        var model = await world.SignedInAsync();
        var cancellation = TestContext.Current.CancellationToken;

        var hidden = await model.CollectDiagnosticReportAsync(cancellation);
        Assert.Contains("Folder 1: <path:", hidden);
        Assert.DoesNotContain("private-folder", hidden);

        model.SetSupportMode(1, false, true);
        Assert.Equal("Folder 1: /home/test/private-folder\n", await model.CollectDiagnosticReportAsync(cancellation));
    }

    [Fact]
    public async Task AStalledReportDoesNotDelayOrFailBackupAndTheLogRecordsTheTimeout()
    {
        var world = new AppWorld();
        using var slot = new SemaphoreSlim(1);
        var engineEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var probeReady = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var providerEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseReport = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var providerExited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var busy = false;
        world.Engine.Backup = async cancellation =>
        {
            engineEntered.TrySetResult();
            await probeReady.Task.WaitAsync(cancellation);
            busy = !await slot.WaitAsync(0, cancellation);
            if (!busy) slot.Release();
            return new RunRecord { Status = busy ? BackupStatus.Failed : BackupStatus.Complete };
        };
        world.Platform.Diagnostics = new TestDiagnostics(async _ =>
        {
            await slot.WaitAsync(CancellationToken.None);
            try
            {
                providerEntered.TrySetResult();
                await releaseReport.Task;
                return [];
            }
            finally
            {
                slot.Release();
                providerExited.TrySetResult();
            }
        });
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, false, false);
        var cancellation = TestContext.Current.CancellationToken;

        try
        {
            var run = RunDiagnosticJobAsync(model, RunKind.Backup);
            await engineEntered.Task.WaitAsync(cancellation);
            var whileEngineWasActive = await Task.WhenAny(providerEntered.Task, Task.Delay(TimeSpan.FromMilliseconds(250), cancellation));
            probeReady.TrySetResult();
            await run.WaitAsync(TimeSpan.FromSeconds(4), cancellation);
            await providerEntered.Task.WaitAsync(cancellation);

            Assert.NotSame(providerEntered.Task, whileEngineWasActive);
            Assert.False(busy);
            Assert.Equal(BackupStatus.Complete, model.Config.LastRun?.Status);

            await model.ShutDownAsync().WaitAsync(TimeSpan.FromSeconds(12), cancellation);
            Assert.Contains("Diagnostic report timed out.", await File.ReadAllTextAsync(model.Config.Runs![0].SupportLog!, cancellation));
        }
        finally
        {
            probeReady.TrySetResult();
            releaseReport.TrySetResult();
            if (providerEntered.Task.IsCompleted) await providerExited.Task.WaitAsync(cancellation);
        }
    }

    [Fact]
    public async Task HistorySaveDuringCollectionCopiesTheFlushedLogWithDiagnostics()
    {
        var world = new AppWorld();
        var requested = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var report = new TaskCompletionSource<IReadOnlyList<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Platform.Diagnostics = new TestDiagnostics(_ =>
        {
            requested.TrySetResult();
            return report.Task;
        });
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, false, false);
        var cancellation = TestContext.Current.CancellationToken;
        var target = Path.Combine(Path.GetDirectoryName(world.ConfigFile)!, "export.ndjson");
        var pickers = new FakePickers();
        pickers.Results.Enqueue(target);
        using var history = new HistoryViewModel(model, pickers, new FakeDialogs(), new FakeFiles());

        try
        {
            await RunDiagnosticJobAsync(model, RunKind.Backup);
            await requested.Task.WaitAsync(cancellation);
            var source = Assert.Single(model.Config.Runs!).SupportLog!;
            var saving = history.SaveSupportLogCommand.ExecuteAsync(source);

            Assert.False(saving.IsCompleted);
            Assert.False(File.Exists(target));
            report.SetResult(["diagnostic tail"]);
            await saving.WaitAsync(cancellation);

            var exported = await File.ReadAllTextAsync(target, cancellation);
            Assert.Equal(await File.ReadAllTextAsync(source, cancellation), exported);
            Assert.Contains("\"stream\":\"stdout\",\"command\":\"backup\"", exported);
            Assert.Contains("diagnostic tail", exported);
        }
        finally
        {
            report.TrySetResult([]);
            await model.ShutDownAsync();
        }
    }

    private static async Task RunDiagnosticJobAsync(AppModel model, RunKind kind)
    {
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnChanged(object? sender, PropertyChangedEventArgs args)
        {
            if (model.Activity is null && model.Config.Runs is [{ } entry, ..] && entry.Kind == kind) finished.TrySetResult();
        }

        model.PropertyChanged += OnChanged;
        try
        {
            if (kind == RunKind.Backup)
            {
                model.BackUpNow();
            }
            else
            {
                model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
            }

            await finished.Task.WaitAsync(TestContext.Current.CancellationToken);
        }
        finally
        {
            model.PropertyChanged -= OnChanged;
        }
    }

    private sealed class TestDiagnostics(Func<DiagnosticContext, CancellationToken, Task<IReadOnlyList<string>>> collect) : IDiagnosticReport
    {
        public TestDiagnostics(Func<CancellationToken, Task<IReadOnlyList<string>>> collect) : this((_, token) => collect(token))
        {
        }

        public int Calls { get; private set; }

        public DiagnosticContext? Context { get; private set; }

        public Task<IReadOnlyList<string>> CollectAsync(DiagnosticContext context, CancellationToken cancellation)
        {
            Calls++;
            Context = context;
            return collect(context, cancellation);
        }
    }

    private static Func<Task<AuthInfo>> StreamingAccount => () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", "connection-1", new Dictionary<string, bool> { [AuthInfo.SupportLogStreaming] = true }));

    [Fact]
    public async Task ASupportLogThatCannotBeWrittenFailsTheBackupAndLeavesTheAppReady()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, false, false);
        await File.WriteAllTextAsync(Path.Combine(Path.GetDirectoryName(world.ConfigFile)!, "Support Logs"), string.Empty, TestContext.Current.CancellationToken);

        model.BackUpNow();

        Assert.Null(model.Activity);
        Assert.True(model.CanBackUpNow);
        Assert.Null(model.Config.ActiveRunStartedAt);
        Assert.Equal(BackupStatus.Failed, model.Config.LastRun?.Status);
    }

    [Fact]
    public async Task ABackupStaysRunningUntilItsSupportLogIsSent()
    {
        var world = new AppWorld();
        world.Account.Me = StreamingAccount;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, false);
        var reply = new TaskCompletionSource<int>();
        world.Account.BatchReply = () => reply.Task;

        model.BackUpNow();

        Assert.False(model.CanBackUpNow);
        Assert.False(model.CanRestore);
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.CanBackUpNow) && model.CanBackUpNow)
            {
                ready.TrySetResult();
            }
        };
        reply.SetResult(200);
        await ready.Task;

        Assert.Equal("session-1", model.Config.Runs![0].SupportCode);
    }

    [Fact]
    public async Task SigningOutDuringASupportModeBackupStillFinishesItsSupportLog()
    {
        var world = new AppWorld();
        world.Account.Me = StreamingAccount;
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        model.SetSupportMode(1, true, false);

        model.BackUpNow();
        model.Logout();
        finish.SetResult(new RunRecord { Status = BackupStatus.Cancelled });

        await world.Account.FinalBatchSent.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task QuittingRecordsTheBackupBeforeItsSupportLogFinishesSending()
    {
        var world = new AppWorld();
        world.Account.Me = StreamingAccount;
        world.Account.BatchReply = () => new TaskCompletionSource<int>().Task;
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };
        var model = await world.SignedInAsync(stopGraces: StopGraces.Default with { Quit = TimeSpan.FromMilliseconds(100), Settle = TimeSpan.FromSeconds(1) });
        model.SetSupportMode(1, true, false);
        model.BackUpNow();

        await model.ShutDownAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        var saved = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);
        Assert.Null(saved.ActiveRunStartedAt);
        Assert.Equal(BackupStatus.Cancelled, saved.LastRun?.Status);
        Assert.Equal("session-1", saved.Runs![0].SupportCode);
    }

    private static Announcement Notice(string id, bool dismissable = true) =>
        new(id, $"Title {id}", "Body", AnnouncementSeverity.Info, dismissable, null, DateTimeOffset.Now.AddDays(1));

    private static Func<string?, Task<IReadOnlyList<Announcement>>> Returning(params Announcement[] announcements) =>
        _ => Task.FromResult<IReadOnlyList<Announcement>>(announcements);

    private static IEnumerable<string> Shown(AppModel model) => model.Announcements.Select(announcement => announcement.Id);

    [Fact]
    public async Task AnnouncementsLoadAtStartWithTheSession()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("a"));

        var model = await world.SignedInAsync();

        Assert.Equal(["a"], Shown(model));
        Assert.Equal(["token"], world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task AnnouncementsLoadWithoutASessionBeforeSigningIn()
    {
        var world = new AppWorld();
        world.Account.Secrets.Delete(SecretKey.AccessToken);
        world.Account.AnnouncementsFor = Returning(Notice("everyone"));

        var model = world.Model();
        await model.StartAsync();

        Assert.Equal(["everyone"], Shown(model));
        Assert.Equal([null], world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task SigningOutAndInAgainReloadsTheAnnouncementsForTheSession()
    {
        var world = new AppWorld();
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.Ready(RepositoryId));
        world.Account.AnnouncementsFor = token => Task.FromResult<IReadOnlyList<Announcement>>(token is null ? [Notice("everyone")] : [Notice("everyone"), Notice("targeted")]);
        var model = await world.SignedInAsync();

        model.Logout();
        var signedOut = Shown(model).ToList();
        await model.StartLoginAsync();

        Assert.Equal(["everyone"], signedOut);
        Assert.Equal(["everyone", "targeted"], Shown(model));
        Assert.Equal(["token", null, "token"], world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task ADismissedAnnouncementStaysHiddenAfterARestart()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("a"), Notice("b"));
        var model = await world.SignedInAsync();

        model.DismissAnnouncement("a");
        await model.FlushConfigAsync();
        var restarted = await world.SignedInAsync();

        Assert.Equal(["b"], Shown(model));
        Assert.Equal(["b"], Shown(restarted));
        Assert.Equal(["a"], restarted.Config.DismissedAnnouncementIds);
    }

    [Fact]
    public async Task AnAnnouncementThatCannotBeDismissedStays()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("a", dismissable: false));
        var model = await world.SignedInAsync();

        model.DismissAnnouncement("a");

        Assert.Equal(["a"], Shown(model));
        Assert.Null(model.Config.DismissedAnnouncements);
    }

    [Fact]
    public async Task DismissalsOfAnnouncementsTheServerNoLongerReturnsAreForgotten()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("a"), Notice("b"));
        var model = await world.SignedInAsync();
        model.DismissAnnouncement("a");
        model.DismissAnnouncement("b");

        world.Account.AnnouncementsFor = Returning(Notice("b"));
        await model.RefreshAnnouncementsAsync();

        Assert.Empty(Shown(model));
        Assert.Equal(["b"], model.Config.DismissedAnnouncementIds);
        await model.FlushConfigAsync();
        Assert.Equal(["b"], world.Model().Config.DismissedAnnouncementIds);
    }

    [Fact]
    public async Task AFailedAnnouncementRefreshKeepsTheLastAnnouncementsWithoutAnError()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("a"));
        var model = await world.SignedInAsync();

        world.Account.AnnouncementsFor = _ => Task.FromException<IReadOnlyList<Announcement>>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        await model.RefreshAnnouncementsAsync();

        Assert.Equal(["a"], Shown(model));
        Assert.Null(model.LastError);
        Assert.True(model.HasSession);
    }

    private static Task<IReadOnlyList<Announcement>> AnnouncementsUnavailable() =>
        Task.FromException<IReadOnlyList<Announcement>>(new HttpRequestException("offline"));

    [Fact]
    public async Task SigningOutHidesTheSessionsAnnouncementsEvenWhenTheSignedOutRefreshFails()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("targeted"));
        var model = await world.SignedInAsync();
        var signedIn = Shown(model).ToList();

        world.Account.AnnouncementsFor = _ => AnnouncementsUnavailable();
        model.Logout();

        Assert.Equal(["targeted"], signedIn);
        Assert.Empty(Shown(model));
        model.Tick();
        Assert.Empty(Shown(model));
    }

    [Fact]
    public async Task AnExpiredSessionHidesItsAnnouncementsEvenWhenTheSignedOutRefreshFails()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = token => token is null ? AnnouncementsUnavailable() : Task.FromResult<IReadOnlyList<Announcement>>([Notice("targeted")]);
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();

        await model.StartAsync();

        Assert.True(model.SessionExpired);
        Assert.Equal(["token", null], world.Account.AnnouncementTokens);
        Assert.Empty(Shown(model));
    }

    [Fact]
    public async Task SwitchingServerShowsTheNewServersAnnouncementsAndIgnoresALateReplyFromTheOldOne()
    {
        var world = new AppWorld();
        world.Account.AnnouncementsFor = Returning(Notice("old-targeted"));
        var model = await world.SignedInAsync();
        var oldServer = model.Config.ServerUrl;
        var newServer = new Uri("https://other.example/");
        var lateReply = new TaskCompletionSource<IReadOnlyList<Announcement>>();
        world.Account.AnnouncementsFor = _ => world.Account.AnnouncementServers[^1] == newServer ? Task.FromResult<IReadOnlyList<Announcement>>([Notice("new")]) : lateReply.Task;

        model.SetServerUrl(newServer);
        lateReply.SetResult([Notice("old")]);
        await Task.Yield();

        Assert.Equal([oldServer, oldServer, newServer], world.Account.AnnouncementServers);
        Assert.Equal(["new"], Shown(model));
        Assert.Equal(newServer, model.Config.ServerUrl);
    }

    [Fact]
    public async Task TheSchedulerTickWaitsBeforeFetchingAnnouncementsAgain()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        model.Tick();

        Assert.Single(world.Account.AnnouncementTokens);
    }

    [Fact]
    public async Task TheFileSecretsNoticeStaysDismissedUntilThisPcIsReset()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        model.DismissFileSecretsNotice();
        await model.FlushConfigAsync();
        Assert.NotNull(model.Config.FileSecretsNoticeDismissedAt);
        Assert.Equal(model.Config.FileSecretsNoticeDismissedAt, new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).FileSecretsNoticeDismissedAt);

        await model.ResetThisPcAsync();

        Assert.Null(model.Config.FileSecretsNoticeDismissedAt);
    }

    [Fact]
    public async Task LosingTheRecoveryKeyDuringABackupShowsItIsMissing()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { LastRun = new RunRecord { StartedAt = DateTimeOffset.Now.AddHours(-1), FinishedAt = DateTimeOffset.Now.AddHours(-1), Status = BackupStatus.Complete } });
        world.Engine.Backup = _ => throw new EngineException(EngineError.MissingMasterKey);

        model.BackUpNow();
        for (var attempt = 0; attempt < 200 && model.Activity is not null; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.Equal(Text.KeyMissingTitle, model.Status.Title);
        Assert.Equal(StatusAction.EnterRecoveryKey, model.Status.Action);
        Assert.False(model.CanBackUpNow);
    }

    [Fact]
    public async Task ASignInTheSecretStoreCannotReadShowsBackupsCannotRunUntilItCan()
    {
        var world = new AppWorld(secrets => new FailingReadStore(secrets));
        var store = (FailingReadStore)world.Account.Secrets;
        var model = world.Model();
        model.UpdateConfig(config => config with { LastRun = new RunRecord { StartedAt = DateTimeOffset.Now.AddHours(-1), FinishedAt = DateTimeOffset.Now.AddHours(-1), Status = BackupStatus.Complete } });
        using var status = new FutoBackups.Presentation.ViewModels.StatusViewModel(model, new Presentation.FakeDialogs(), new Presentation.FakeShell());

        await model.StartAsync();

        Assert.Equal(Text.StatusCannotBackUp, model.Status.Title);
        Assert.Equal("The secret store failed with 1312.", model.Status.Subtitle);
        Assert.Equal(StatusAction.None, model.Status.Action);
        Assert.Equal((Text.StatusCannotBackUp, "The secret store failed with 1312."), (status.CompactTitle, status.CompactSubtitle));
        Assert.False(status.ShowsBackUpAction);

        store.Fails = false;
        await model.StartAsync();

        Assert.Equal(Text.StatusProtected, model.Status.Title);
        Assert.Equal(Text.StatusProtected, status.CompactTitle);
    }

    [Fact]
    public async Task ConfigUpdatesReportTheWriteError()
    {
        var world = new AppWorld();
        var model = world.Model();
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");

        model.UpdateConfig(config => config with { KeepAwake = false });
        await model.FlushConfigAsync();

        Assert.NotNull(model.LastError);
        Assert.False(model.Config.KeepsAwake);

        blocker.Delete();

        model.UpdateConfig(config => config with { KeepAwake = false });
        await model.FlushConfigAsync();
        Assert.False(new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).KeepsAwake);
    }

    [Fact]
    public async Task AnUploadLimitOrRetentionThatCouldNotBeWrittenSaysSoAndIsNotApplied()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var before = (model.Config.Throttle, model.Config.SnapshotRetention);
        var throttle = model.Config.Throttle with { BytesPerSec = 87_500 };
        var retention = new SnapshotRetention(new RetentionPolicy { KeepWithin = "90d" });
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");

        var refused = await model.SetThrottleAsync(_ => throttle);

        Assert.NotNull(refused);
        Assert.Equal(model.LastError, refused);
        Assert.Equal(refused, await model.SetRetentionAsync(retention));
        Assert.Equal(before, (model.Config.Throttle, model.Config.SnapshotRetention));

        blocker.Delete();

        Assert.Null(await model.SetThrottleAsync(_ => throttle));
        Assert.Null(await model.SetRetentionAsync(retention));
        Assert.Equal((throttle, retention), (model.Config.Throttle, model.Config.SnapshotRetention));
        var stored = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);
        Assert.Equal((throttle, retention), (stored.Throttle, stored.SnapshotRetention));
    }

    [Fact]
    public async Task SavingAnUploadLimitWaitsForTheDiskAndKeepsSettingsChangedInTheMeantime()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;
        model.Logout();
        var previous = model.Config.Throttle;
        var throttle = previous with { BytesPerSec = 87_500 };
        var saving = model.SetThrottleAsync(_ => throttle);
        try
        {
            model.UpdateConfig(config => config with { Host = "study-pc" });

            Assert.False(saving.IsCompleted);
            Assert.Equal(previous, model.Config.Throttle);
            Assert.Equal("study-pc", model.Config.Host);
        }
        finally
        {
            forgotten.SetResult();
        }

        Assert.Null(await saving.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
        await model.FlushConfigAsync();
        var stored = new ConfigStore(world.ConfigFile).Load("test-pc", world.Platform.Home, world.Platform.Desktop);
        Assert.Equal((throttle, "study-pc"), (stored.Throttle, stored.Host));
    }

    [Fact]
    public async Task TurningDiskSnapshotsOffIsSavedAndReported()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();

        model.SetDiskSnapshots(false);
        model.SetDiskSnapshots(false);
        await model.FlushConfigAsync();

        Assert.False(model.Config.UsesDiskSnapshots);
        Assert.False(new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).UsesDiskSnapshots);
        for (var attempt = 0; attempt < 200 && !world.Account.Logs.Any(log => log.Summary == "Updated disk snapshots"); attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.Equal(false, Assert.Single(world.Account.Logs, log => log.Summary == "Updated disk snapshots").Data["enabled"]);
    }

    [Fact]
    public async Task SigningOutForgetsTheSignInAwayFromTheMainContextAndQuittingWaitsForIt()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        var main = new MarkedContext();

        await main.RunAsync(() =>
        {
            model.Logout();
            return Task.CompletedTask;
        });
        await model.ShutDownAsync();

        Assert.Null(store.Get(SecretKey.AccessToken));
        Assert.NotSame(main, Assert.Single(store.Changes, change => change.Change == "delete AccessToken").Context);
    }

    [Fact]
    public async Task AnExpiredSessionForgetsTheSignInAwayFromTheMainContext()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var model = world.Model();
        var main = new MarkedContext();

        await main.RunAsync(model.StartAsync);
        await model.ShutDownAsync();

        Assert.True(model.SessionExpired);
        Assert.Null(store.Get(SecretKey.AccessToken));
        Assert.NotSame(main, Assert.Single(store.Changes, change => change.Change == "delete AccessToken").Context);
    }

    [Theory]
    [InlineData("token", null)]
    [InlineData("replacement-token", "replacement-token")]
    public async Task AnExpiredSessionOnlyForgetsItsOwnStoredToken(string storedToken, string? remainingToken)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Account.Secrets.Set(SecretKey.AccessToken, storedToken);
        world.Account.Repositories = () => Task.FromException<IReadOnlyList<RemoteRepository>>(AppWorld.Unauthorized());

        await model.RefreshStorageAsync();
        await model.ShutDownAsync();

        Assert.True(model.SessionExpired);
        Assert.False(model.HasSession);
        Assert.Equal(remainingToken, world.Account.Secrets.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task SigningOutClearsTheStoredTokenAndRevokesTheModelsToken()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Account.Secrets.Set(SecretKey.AccessToken, "replacement-token");
        var revoked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () =>
        {
            revoked.SetResult();
            return Task.CompletedTask;
        };

        model.Logout();
        await model.ShutDownAsync();
        await revoked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.False(model.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal(["token"], world.Account.SignedOutTokens);
    }

    [Fact]
    public async Task PinningToProductionForgetsTheTestServerSignInAwayFromTheMainContext()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets), server: new Uri("http://localhost:3020/"));
        var store = (BackgroundStore)world.Account.Secrets;
        world.Platform.AllowsServerSelection = false;
        var model = world.Model();
        var main = new MarkedContext();

        await main.RunAsync(model.StartAsync);

        Assert.False(model.HasSession);
        Assert.Null(store.Get(SecretKey.AccessToken));
        Assert.NotSame(main, Assert.Single(store.Changes, change => change.Change == "delete AccessToken").Context);
    }

    [Fact]
    public async Task PinningDoesNotSaveProductionSettingsUntilTheTestServerTokenIsGone()
    {
        var testServer = new Uri("http://localhost:3020/");
        var world = new AppWorld(secrets => new BackgroundStore(secrets), server: testServer);
        var store = (BackgroundStore)world.Account.Secrets;
        world.Platform.AllowsServerSelection = false;
        var model = world.Model();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;
        var configStore = new ConfigStore(world.ConfigFile);

        var starting = model.StartAsync();
        Uri serverBeforeDelete;
        try
        {
            await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            model.UpdateConfig(config => config with { Host = "study-pc" });
            await model.FlushConfigAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            serverBeforeDelete = configStore.Load("test-pc", world.Platform.Home, world.Platform.Desktop).ServerUrl;
        }
        finally
        {
            forgotten.SetResult();
            await starting;
        }

        await model.FlushConfigAsync();
        var saved = configStore.Load("test-pc", world.Platform.Home, world.Platform.Desktop);
        Assert.Equal(testServer, serverBeforeDelete);
        Assert.Equal(AppConfig.ProductionServerUrl, saved.ServerUrl);
        Assert.Equal("study-pc", saved.Host);
    }

    [Fact]
    public async Task AFailedPinnedTokenDeleteLeavesTheOldServerOnDiskForTheNextStartup()
    {
        var testServer = new Uri("http://localhost:3020/");
        var world = new AppWorld(secrets => new BackgroundStore(secrets), server: testServer);
        var store = (BackgroundStore)world.Account.Secrets;
        store.DeletesWaitFor = Task.FromException(new IOException("keyring locked"));
        world.Platform.AllowsServerSelection = false;
        var model = world.Model();

        await model.StartAsync();
        await model.FlushConfigAsync();

        Assert.False(model.HasSession);
        Assert.NotNull(model.SessionLoadFailure);
        Assert.Equal("token", store.Get(SecretKey.AccessToken));
        Assert.Equal(testServer, new ConfigStore(world.ConfigFile).Load("test-pc", world.Platform.Home, world.Platform.Desktop).ServerUrl);
    }

    [Fact]
    public async Task QuittingBeforeStartupLeavesTheOldServerForTheNextStartupToPin()
    {
        var testServer = new Uri("http://localhost:3020/");
        var world = new AppWorld(server: testServer);
        world.Platform.AllowsServerSelection = false;
        var configStore = new ConfigStore(world.ConfigFile);
        using var model = world.Model();

        Assert.Equal(AppConfig.ProductionServerUrl, model.Config.ServerUrl);
        await model.FlushConfigAsync();
        Assert.Equal(testServer, configStore.Load("test-pc", world.Platform.Home, world.Platform.Desktop).ServerUrl);
        Assert.Equal("token", world.Account.Secrets.Get(SecretKey.AccessToken));

        using var restarted = world.Model();
        await restarted.StartAsync();
        await restarted.FlushConfigAsync();

        Assert.False(restarted.HasSession);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Equal(AppConfig.ProductionServerUrl, configStore.Load("test-pc", world.Platform.Home, world.Platform.Desktop).ServerUrl);
    }

    [Fact]
    public async Task EnteringALostRecoveryKeyStoresItAwayFromTheMainContext()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        world.Engine.StoredKey = null;
        store.Delete(SecretKey.MasterKey);
        var model = await world.SignedInAsync();
        var main = new MarkedContext();
        string? error = "not entered";

        await main.RunAsync(async () => error = await model.ImportRecoveryKeyAsync(EngineFixture.MasterKey));

        Assert.Null(error);
        Assert.True(model.HasMasterKey);
        Assert.Equal(EngineFixture.MasterKey, store.Get(SecretKey.MasterKey));
        Assert.NotSame(main, Assert.Single(store.Changes, change => change.Change == "set MasterKey").Context);
    }

    [Fact]
    public async Task ResettingThisPcClearsEverySecretAwayFromTheMainContext()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        var main = new MarkedContext();

        await main.RunAsync(model.ResetThisPcAsync);

        Assert.Null(store.Get(SecretKey.AccessToken));
        Assert.Null(store.Get(SecretKey.MasterKey));
        Assert.Equal(Enum.GetValues<SecretKey>().Select(key => $"delete {key}"), store.Changes.Select(change => change.Change));
        Assert.DoesNotContain(store.Changes, change => change.Context == main);
    }

    [Fact]
    public async Task SwitchingServerSavesTheNewServerOnlyOnceTheOldSignInIsForgotten()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;
        var other = new Uri("https://other.example/");

        model.SetServerUrl(other);
        await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await Task.WhenAny(model.FlushConfigAsync(), Task.Delay(300, TestContext.Current.CancellationToken));
        var serverWhileForgetting = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).ServerUrl;
        forgotten.SetResult();
        await model.FlushConfigAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(AppConfig.ProductionServerUrl, serverWhileForgetting);
        Assert.Equal(other, new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).ServerUrl);
        Assert.Null(store.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task SigningInOnANewServerStoresTheTokenOnlyOnceTheServerIsSaved()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;
        var other = new Uri("https://other.example/");
        Uri? serverAtTokenWrite = null;
        var configStore = new ConfigStore(world.ConfigFile);

        model.SetServerUrl(other);
        await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        store.BeforeSet = key =>
        {
            if (key == SecretKey.AccessToken)
            {
                serverAtTokenWrite = configStore.Load("test-pc", world.Platform.Home, world.Platform.Desktop).ServerUrl;
            }
        };

        var signingIn = model.StartLoginAsync();
        var tokenWritesWhileForgetting = store.Changes.Count(change => change.Change == "set AccessToken");
        forgotten.SetResult();
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Equal(0, tokenWritesWhileForgetting);
        Assert.True(model.HasSession);
        Assert.Equal(other, serverAtTokenWrite);
    }

    [Fact]
    public async Task SigningInOnANewServerWhoseSaveFailsStoresNoToken()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        Directory.CreateDirectory(world.ConfigFile + ".tmp");

        model.SetServerUrl(new Uri("https://other.example/"));
        await model.StartLoginAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Null(store.Get(SecretKey.AccessToken));
        Assert.IsType<LoginState.Failed>(model.Login);
        Assert.False(model.HasSession);

        using var restarted = world.Model();
        await restarted.StartAsync();
        Assert.False(restarted.HasSession);
    }

    [Fact]
    public async Task SigningOutWhileALostRecoveryKeyIsBeingStoredLeavesNoKeyBehind()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        world.Engine.StoredKey = null;
        store.Delete(SecretKey.MasterKey);
        var model = await world.SignedInAsync();
        store.MasterKeyWrites.Reset();

        var importing = model.ImportRecoveryKeyAsync(EngineFixture.MasterKey);
        await store.MasterKeyWriteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        model.Logout();
        store.MasterKeyWrites.Set();
        var error = await importing.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await model.ShutDownAsync();

        Assert.Null(error);
        Assert.False(model.HasMasterKey);
        Assert.Null(store.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task SigningOutWhileANewBackupsKeyIsBeingStoredPutsTheEarlierKeyBack()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets), withRepository: false);
        var store = (BackgroundStore)world.Account.Secrets;
        var model = world.Model();
        await model.StartAsync();
        store.MasterKeyWrites.Reset();
        var typed = RepositoryKeys.GenerateMasterKey();

        var starting = model.StartNewBackupWithKeyAsync(typed);
        await store.MasterKeyWriteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        model.Logout();
        store.MasterKeyWrites.Set();
        var error = await starting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await model.ShutDownAsync();

        Assert.Null(error);
        Assert.Equal(EngineFixture.MasterKey, store.Get(SecretKey.MasterKey));
    }

    [Fact]
    public async Task SigningInAgainWhileTheOldSignInIsStillBeingForgottenKeepsTheNewOne()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;

        model.Logout();
        var signingIn = model.StartLoginAsync();
        forgotten.SetResult();
        await signingIn.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(model.HasSession);
        Assert.Equal("token", store.Get(SecretKey.AccessToken));
        Assert.Equal(["delete AccessToken", "set AccessToken"], store.Changes.Select(change => change.Change));
    }

    [Fact]
    public async Task QuittingWhileThisPcIsBeingResetWaitsUntilEverySecretAndTheSettingsAreGone()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var model = await world.SignedInAsync();
        await model.FlushConfigAsync();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;
        var resetting = model.ResetThisPcAsync();
        await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        var quitting = model.ShutDownAsync();
        var quitMidReset = await Task.WhenAny(quitting, Task.Delay(300, TestContext.Current.CancellationToken)) == quitting;
        forgotten.SetResult();
        await quitting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.False(quitMidReset);
        Assert.All(Enum.GetValues<SecretKey>(), key => Assert.Null(store.Get(key)));
        Assert.False(File.Exists(world.ConfigFile));
        Assert.False(model.IsResetting);
        Assert.True(await resetting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task QuittingWaitsForTheSignInThatABackupEndingWithAnExpiredSessionForgets()
    {
        var world = new AppWorld(secrets => new BackgroundStore(secrets));
        var store = (BackgroundStore)world.Account.Secrets;
        var rejected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Backup = async _ =>
        {
            await rejected.Task;
            throw new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null);
        };
        var model = await world.SignedInAsync();
        var forgotten = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = forgotten.Task;
        model.BackUpNow();

        var quitting = model.ShutDownAsync();
        rejected.SetResult();
        await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        var quitBeforeTheSignInWasForgotten = await Task.WhenAny(quitting, Task.Delay(300, TestContext.Current.CancellationToken)) == quitting;
        forgotten.SetResult();
        await quitting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(model.SessionExpired);
        Assert.False(quitBeforeTheSignInWasForgotten);
        Assert.Null(store.Get(SecretKey.AccessToken));
    }

    [Fact]
    public async Task ASettingThatCannotBeWrittenSaysSo()
    {
        var world = new AppWorld();
        var model = world.Model();
        Directory.CreateDirectory(world.ConfigFile + ".tmp");

        model.UpdateConfig(config => config with { Host = "study-pc" });
        await model.FlushConfigAsync();

        Assert.StartsWith(Text.ErrorCouldNotSaveSettings.Split("{0}")[0], model.LastError);
        Assert.Equal("study-pc", model.Config.Host);
    }

    [Fact]
    public async Task NothingIsWrittenToTheSettingsWhileThisPcIsBeingReset()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var loggingOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var loggedOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () =>
        {
            loggingOut.TrySetResult();
            return loggedOut.Task;
        };
        var resetting = model.ResetThisPcAsync();
        await loggingOut.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        model.UpdateConfig(config => config with { Host = "study-pc" });
        await model.FlushConfigAsync();
        var hostDuringReset = new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows).Host;
        loggedOut.SetResult();
        await resetting;
        await model.FlushConfigAsync();

        Assert.Equal("test-pc", hostDuringReset);
        Assert.False(File.Exists(world.ConfigFile));
    }

    [Fact]
    public async Task ChangingASettingNeverWaitsForTheDisk()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Only Unix file systems hold named pipes.");
        var world = new AppWorld();
        var model = world.Model();
        var pending = world.ConfigFile + ".tmp";
        await MakeFifoAsync(pending);

        await Task.Run(() => model.UpdateConfig(config => config with { Host = "study-pc" }), TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        var written = await ReadFifoAsync(pending);
        await model.FlushConfigAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        File.Delete(world.ConfigFile);

        Assert.Equal("study-pc", model.Config.Host);
        Assert.Contains("study-pc", written, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ResettingThisPcWaitsForTheLastSettingsWriteBeforeRemovingTheSettings()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Only Unix file systems hold named pipes.");
        var world = new AppWorld();
        var model = world.Model();
        var pending = world.ConfigFile + ".tmp";
        await MakeFifoAsync(pending);
        await Task.Run(() => model.UpdateConfig(config => config with { Host = "study-pc" }), TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        var resetting = model.ResetThisPcAsync();
        var resetBeforeTheWrite = await Task.WhenAny(resetting, Task.Delay(300, TestContext.Current.CancellationToken)) == resetting;
        await ReadFifoAsync(pending);
        await resetting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        await model.FlushConfigAsync().WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.False(resetBeforeTheWrite);
        Assert.False(File.Exists(world.ConfigFile));
    }

    [Fact]
    public async Task QuittingWaitsForTheLastSettingsWrite()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Only Unix file systems hold named pipes.");
        var world = new AppWorld();
        var model = world.Model();
        var pending = world.ConfigFile + ".tmp";
        await MakeFifoAsync(pending);
        await Task.Run(() => model.UpdateConfig(config => config with { Host = "study-pc" }), TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        var quitting = model.ShutDownAsync();
        var quitBeforeTheWrite = await Task.WhenAny(quitting, Task.Delay(300, TestContext.Current.CancellationToken)) == quitting;
        var written = await ReadFifoAsync(pending);
        await quitting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        File.Delete(world.ConfigFile);

        Assert.False(quitBeforeTheWrite);
        Assert.Contains("study-pc", written, StringComparison.Ordinal);
    }

    private static async Task<string> ReadFifoAsync(string path)
    {
        var start = new ProcessStartInfo("cat", [path]) { RedirectStandardOutput = true };
        using var reader = Process.Start(start) ?? throw new InvalidOperationException("cat did not start");
        var cancellation = TestContext.Current.CancellationToken;
        try
        {
            var contents = reader.StandardOutput.ReadToEndAsync(cancellation);
            await Task.WhenAll(contents, reader.WaitForExitAsync(cancellation)).WaitAsync(TimeSpan.FromSeconds(10), cancellation);
            Assert.Equal(0, reader.ExitCode);
            return await contents;
        }
        finally
        {
            if (!reader.HasExited)
            {
                reader.Kill();
                await reader.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
            }
        }
    }

    private static async Task MakeFifoAsync(string path)
    {
        using var mkfifo = Process.Start(new ProcessStartInfo("mkfifo", [path])) ?? throw new InvalidOperationException("mkfifo did not start");
        await mkfifo.WaitForExitAsync(TestContext.Current.CancellationToken);
        Assert.Equal(0, mkfifo.ExitCode);
    }
}
