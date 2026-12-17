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
    private sealed class Probe(AppModel model) : ModelViewModel(model)
    {
        public string Host => Model.Config.Host;

        public IReadOnlyList<string> Folders => Model.Config.Folders.ToList();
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
}
