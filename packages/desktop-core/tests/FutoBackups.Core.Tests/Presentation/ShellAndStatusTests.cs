using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Core.Util;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Presentation;

public class ShellAndStatusTests
{
    private static readonly Snapshot Snapshot = new("snap-1", "snap-1", DateTimeOffset.Now, [@"C:\Users\test\Documents"], "test-pc", [], null, null, null);

    private sealed class Probe(AppModel model) : ModelViewModel(model)
    {
        public string Host => Model.Config.Host;

        public IReadOnlyList<string> Folders => Model.Config.Folders.ToList();
    }

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        for (var attempt = 0; attempt < 200 && !condition(); attempt++)
        {
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task ADerivedPropertyIsAnnouncedOnlyWhenItsValueChanges()
    {
        var model = await new AppWorld().SignedInAsync();
        using var probe = new Probe(model);
        model.UpdateConfig(config => config with { Host = "first-pc" });
        var changed = new List<string?>();
        probe.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        model.UpdateConfig(config => config with { Host = "study-pc" });
        model.UpdateConfig(config => config with { Folders = config.Folders.ToList() });

        Assert.Equal([nameof(Probe.Host)], changed);
    }

    [Theory]
    [InlineData(StatusTint.Critical)]
    [InlineData(StatusTint.Success)]
    public async Task ACompletionOpensWithItsTintAndIsConsumed(StatusTint tint)
    {
        var model = await new AppWorld().SignedInAsync();
        using var shell = new ShellViewModel(model);

        model.Completion = new Completion("Backup finished", "All done", tint);

        Assert.True(shell.IsCompletionOpen);
        Assert.Equal(("Backup finished", "All done", tint), (shell.CompletionTitle, shell.CompletionMessage, shell.CompletionTint));
        Assert.Null(model.Completion);
    }

    [Fact]
    public async Task TheStatusShowsTheModelsIconAndTint()
    {
        var model = await new AppWorld().SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());

        Assert.Equal(model.Status.Icon, status.Icon);
        Assert.Equal(model.Status.Tint, status.Tint);
    }

    [Fact]
    public async Task TheAbsoluteTimeIsOfferedOnlyWhileTheSubtitleNamesATime()
    {
        var world = new AppWorld();
        var finished = DateTimeOffset.Now.AddHours(-2);
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        world.Engine.Backup = async cancellation =>
        {
            await Task.Delay(Timeout.Infinite, cancellation);
            return new RunRecord();
        };

        model.UpdateConfig(config => config with { LastRun = new RunRecord { StartedAt = finished.AddMinutes(-5), FinishedAt = finished, Status = BackupStatus.Complete } });
        Assert.Equal(Format.Absolute(finished), status.LastBackupTooltip);

        model.UpdateConfig(config => config with { LastRun = config.LastRun! with { Status = BackupStatus.Warn, Message = "FUTO Backups could not read 3 files." } });
        Assert.Null(status.LastBackupTooltip);

        model.UpdateConfig(config => config with { LastRun = config.LastRun! with { Status = BackupStatus.Complete, Message = null } });
        model.BackUpNow();
        Assert.Null(status.LastBackupTooltip);
        model.Cancel();
    }

    [Fact]
    public async Task TheUploadDetailsFollowALimitChangedDuringABackup()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => new TaskCompletionSource<RunRecord>().Task;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        model.BackUpNow();
        world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.5), new UploadSpeed(1_000_000, 50_000, 50_000, 50_000, Throttle: Throttle.Unthrottled)));
        var changes = new List<string?>();
        status.PropertyChanged += (_, args) => changes.Add(args.PropertyName);

        await model.SetThrottleAsync(_ => new Throttle(512 * 1024));

        Assert.Contains(nameof(StatusViewModel.UploadDetails), changes);
        Assert.Contains(Format.Rate(512 * 1024), status.UploadDetails, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheFilesResumedFromAnInterruptedBackupShowWhileTheBackupUploadsAndNotAfter()
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        model.BackUpNow();

        world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.5), new UploadSpeed()));
        var beforeAnyResumedFile = (status.HasResumedText, status.ResumedText);
        world.Engine.Reporting(new EngineActivity.BackingUp(new BackupProgress(0.5, FilesResumed: 2, BytesResumed: 3_000_000), new UploadSpeed()));
        var uploading = (status.HasResumedText, status.ResumedText);
        finish.SetResult(new RunRecord { Status = BackupStatus.Complete, FilesResumed = 2, BytesResumed = 3_000_000 });
        await Task.Yield();

        Assert.Equal((false, string.Empty), beforeAnyResumedFile);
        Assert.Equal((true, "2 files (3 MB) resumed from the interrupted backup"), uploading);
        Assert.Null(model.Activity);
        Assert.Equal((false, string.Empty), (status.HasResumedText, status.ResumedText));
    }

    [Fact]
    public async Task TheFilesResumedFromAnInterruptedBackupAreHiddenWhileTheBackupIsCancelled()
    {
        var world = new AppWorld();
        world.Engine.Backup = _ => new TaskCompletionSource<RunRecord>().Task;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        model.BackUpNow();
        world.Engine.Reporting!(new EngineActivity.BackingUp(new BackupProgress(0.5, FilesResumed: 2, BytesResumed: 3_000_000), new UploadSpeed()));

        model.Cancel();

        Assert.Equal(ActivityPhase.BackingUp, model.Activity);
        Assert.True(model.IsCancelling);
        Assert.Equal((false, string.Empty), (status.HasResumedText, status.ResumedText));
    }

    [Fact]
    public async Task AddingFoldersFromTheStatusOpensTheFoldersPage()
    {
        var shell = new FakeShell();
        using var status = new StatusViewModel(await new AppWorld().SignedInAsync(), new FakeDialogs(), shell);

        status.AddFoldersCommand.Execute(null);

        Assert.Equal(["folders"], shell.Calls);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task SigningOutAsksFirstAndStaysSignedInWhenDeclined(bool confirms, bool signedIn)
    {
        var model = await new AppWorld().SignedInAsync();
        var dialogs = new FakeDialogs { Confirms = confirms };
        using var status = new StatusViewModel(model, dialogs, new FakeShell());

        await status.SignOutCommand.ExecuteAsync(null);

        Assert.Single(dialogs.Shown);
        Assert.Equal([ConfirmKind.Destructive], dialogs.Kinds);
        Assert.Equal(signedIn, model.SignedIn);
    }

    [Fact]
    public async Task EnteringAMissingRecoveryKeyWhileSignedInKeepsTheMainWindow()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        var model = await world.SignedInAsync();
        using var shell = new ShellViewModel(model);
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());

        status.EnterRecoveryKeyCommand.Execute(null);

        Assert.True(shell.IsInFlow);
        Assert.True(shell.IsKeyEntryOverMain);
        Assert.False(shell.ShowsFlowPage);
        Assert.True(status.NeedsAttention);
        Assert.False(status.IsRestoring);
    }

    [Fact]
    public async Task EnteringTheRecoveryKeyBeforeSigningInIsPartOfTheFlow()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        var model = world.Model();
        model.UpdateConfig(config => config with { RecoveryKeyConfirmedAt = null });
        await model.StartAsync();
        using var shell = new ShellViewModel(model);

        Assert.IsType<RecoveryKeyStep.ImportKey>(model.RecoveryKeyStep);
        Assert.False(shell.IsKeyEntryOverMain);
        Assert.True(shell.ShowsFlowPage);
    }

    [Fact]
    public async Task TheTrayNamesAnExpiredSessionAndAsksASignedOutPcToSignIn()
    {
        var world = new AppWorld();
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        var expired = world.Model();
        await expired.StartAsync();
        using var expiredStatus = new StatusViewModel(expired, new FakeDialogs(), new FakeShell());
        var signedOut = await new AppWorld().SignedInAsync();
        using var signedOutStatus = new StatusViewModel(signedOut, new FakeDialogs(), new FakeShell());

        signedOut.Logout();

        Assert.Equal((Text.StatusSignedOut, Text.StatusSignedOutSubtitle), (expiredStatus.CompactTitle, expiredStatus.CompactSubtitle));
        Assert.Equal((Text.CommonNotSignedIn, Text.TraySignInHint), (signedOutStatus.CompactTitle, signedOutStatus.CompactSubtitle));
        Assert.True(expiredStatus.ShowsSignInAction);
        Assert.False(expiredStatus.CanBackUp);
        Assert.False(signedOutStatus.CanBackUp);
    }

    [Fact]
    public async Task ARestoreRefusedDuringABackupSaysSoWhileTheBackupRunsAndNotAfter()
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        model.BackUpNow();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        var whileRunning = (status.HasRefusal, status.RefusalText, status.HasError);
        finish.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Task.Yield();

        Assert.Equal((true, Text.ErrorBackupRunning, false), whileRunning);
        Assert.Null(model.Activity);
        Assert.Equal((false, string.Empty, false), (status.HasRefusal, status.RefusalText, status.HasError));
        Assert.Empty(world.Engine.FolderRestores);
    }

    [Fact]
    public async Task ARestoreRefusedDuringARestoreSaysARestoreIsRunningUntilDismissed()
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<IReadOnlyList<string>>();
        world.Engine.Restore = () => finish.Task;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Elsewhere");
        var refusal = status.RefusalText;
        status.DismissRefusalCommand.Execute(null);

        Assert.Equal(Text.ErrorRestoreRunning, refusal);
        Assert.False(status.HasRefusal);
        Assert.Single(world.Engine.FolderRestores);
        finish.SetResult([]);
    }

    [Fact]
    public async Task ARefusalStaysUntilTheBackupIsDeletedWhenTheDeletionStoppedABackupFirst()
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        var model = await world.SignedInAsync();
        var signingIn = new TaskCompletionSource<AuthInfo>();
        world.Account.Me = () => signingIn.Task;
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());
        model.BackUpNow();
        model.StartBackupDeletion();

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        var whileStopping = status.RefusalText;
        finish.SetResult(new RunRecord { Status = BackupStatus.Cancelled });
        await WaitUntilAsync(() => model.Activity is null);
        var whileDeleting = (status.HasRefusal, status.RefusalText);
        signingIn.SetCanceled(TestContext.Current.CancellationToken);
        await WaitUntilAsync(() => !model.BackupDeletion.IsRunning);

        Assert.Equal(Text.ErrorBackupRunning, whileStopping);
        Assert.Equal((true, Text.ErrorOperationRunning), whileDeleting);
        Assert.False(model.BackupDeletion.IsRunning);
        Assert.Equal((false, string.Empty), (status.HasRefusal, status.RefusalText));
        Assert.Empty(world.Engine.FolderRestores);
    }

    [Fact]
    public async Task ARestoreRefusedWhileThisPcIsResetSaysSoUntilTheResetEnds()
    {
        var world = new AppWorld();
        var signedOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () => signedOut.Task;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());

        var resetting = model.ResetThisPcAsync();
        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");
        var whileResetting = (status.HasRefusal, status.RefusalText);
        signedOut.SetResult();
        await resetting;

        Assert.Equal((true, Text.ErrorOperationRunning), whileResetting);
        Assert.Equal((false, string.Empty), (status.HasRefusal, status.RefusalText));
        Assert.Empty(world.Engine.FolderRestores);
    }

    [Fact]
    public async Task ARestoreRefusedForAReasonOtherThanARunningOperationStillShowsAsAnError()
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        var model = await world.SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());

        model.RestoreSnapshot(Snapshot, @"C:\Users\test\Restored");

        Assert.Equal((true, Text.ErrorMissingKey), (status.HasError, status.ErrorText));
        Assert.False(status.HasRefusal);
        Assert.Equal(Text.ErrorMissingKey, model.RestoreUnavailableReason);
    }
}
