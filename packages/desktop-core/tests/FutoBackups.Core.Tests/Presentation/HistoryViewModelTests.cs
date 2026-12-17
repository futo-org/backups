using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Presentation;

public class HistoryViewModelTests
{
    private static readonly DateTimeOffset At = DateTimeOffset.Parse("2026-11-20T12:00:00Z", CultureInfo.InvariantCulture);

    private static readonly Snapshot Snapshot = new("snap-1", "snap-1", At, [@"C:\Users\test\Documents"], "test-pc", [], null, null, null);

    private readonly FakePickers pickers = new();
    private readonly FakeDialogs dialogs = new();
    private readonly FakeFiles files = new();

    private async Task<HistoryViewModel> HistoryAsync(AppWorld world) => new(await world.SignedInAsync(), pickers, dialogs, files);

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        for (var attempt = 0; attempt < 200 && !condition(); attempt++)
        {
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
    }

    [Theory]
    [InlineData(RunKind.Restore, BackupStatus.Complete, StatusIcon.Download)]
    [InlineData(RunKind.Restore, BackupStatus.Warn, StatusIcon.Warning)]
    [InlineData(RunKind.Restore, BackupStatus.Failed, StatusIcon.Cross)]
    [InlineData(RunKind.Restore, BackupStatus.Cancelled, StatusIcon.Pause)]
    [InlineData(RunKind.Backup, BackupStatus.Complete, StatusIcon.Check)]
    [InlineData(RunKind.Backup, BackupStatus.Warn, StatusIcon.Warning)]
    [InlineData(RunKind.Backup, BackupStatus.Failed, StatusIcon.Cross)]
    [InlineData(RunKind.Backup, BackupStatus.Cancelled, StatusIcon.Pause)]
    public void ARunIsShownWithTheIconForItsKindAndOutcome(RunKind kind, BackupStatus status, StatusIcon icon) =>
        Assert.Equal(icon, RunItem.From(new RunEntry(kind, status, At, At)).Icon);

    [Theory]
    [InlineData(false, StatusTint.Success)]
    [InlineData(true, StatusTint.Critical)]
    public async Task AFinishedRestoreReportsItsOutcomeAndCanRevealWhatItRestored(bool fails, StatusTint tint)
    {
        var world = new AppWorld();
        world.Engine.Restore = fails
            ? () => Task.FromException<IReadOnlyList<string>>(new UnauthorizedAccessException("denied"))
            : () => Task.FromResult<IReadOnlyList<string>>([@"C:\Restored\Documents"]);
        using var history = await HistoryAsync(world);
        pickers.Results.Enqueue(@"C:\Restored");

        await history.RestoreCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));
        await WaitUntilAsync(() => history.IsRestoreResultOpen);
        await history.RevealRestoredCommand.ExecuteAsync(null);

        Assert.Equal([$"folder {Text.HistoryRestoreHere} {StandardFolder.Downloads}"], pickers.Requests);
        Assert.Equal(tint, history.RestoreResultTint);
        Assert.Equal(!fails, history.CanRevealRestored);
        Assert.Equal(fails ? [] : [@"reveal C:\Restored\Documents"], files.Calls);
    }

    [Fact]
    public async Task AWriteOnceBackupSaysItKeepsEverySnapshot()
    {
        using var history = await HistoryAsync(new AppWorld());
        history.Model.SetRetention(RetentionPreset.Days15.Retention());
        var raised = new List<string?>();
        history.PropertyChanged += (_, args) => raised.Add(args.PropertyName);

        history.Model.UpdateConfig(config => config with { WriteOnce = true });

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.HistoryRetentionLine, Text.RetentionKeepAllSnapshots), history.RetentionLine);
        Assert.Contains(nameof(HistoryViewModel.RetentionLine), raised);
        Assert.Equal(RetentionPreset.Days15.Retention(), history.Model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task ABrowseThatIsCancelledRestoresNothing()
    {
        using var history = await HistoryAsync(new AppWorld());

        await history.BrowseCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));

        Assert.Equal(["browse snap-1"], dialogs.Shown);
        Assert.Empty(pickers.Requests);
    }

    [Fact]
    public async Task APickedSelectionIsRestoredWhereTheUserChooses()
    {
        var world = new AppWorld();
        var restored = new TaskCompletionSource();
        world.Engine.Restore = () =>
        {
            restored.TrySetResult();
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        dialogs.Browsed = [new SnapshotEntry("a.txt", "/C/Users/test/Documents/a.txt", ResticNodeKind.File)];
        using var history = await HistoryAsync(world);
        pickers.Results.Enqueue(@"C:\Restored");

        await history.BrowseCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));

        await restored.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        var restore = Assert.Single(world.Engine.SelectionRestores);
        Assert.Equal(("snap-1", @"C:\Restored"), (restore.SnapshotId, restore.Target));
        Assert.Equal(dialogs.Browsed, restore.Selection);
        Assert.Empty(world.Engine.FolderRestores);
        Assert.Single(pickers.Requests);
    }

    [Fact]
    public async Task ASupportLogIsSavedWhereTheUserChooses()
    {
        var folder = Directory.CreateTempSubdirectory("futo-history-").FullName;
        var source = Path.Combine(folder, "run.ndjson");
        var target = Path.Combine(folder, "saved.ndjson");
        await File.WriteAllTextAsync(source, "{}", TestContext.Current.CancellationToken);
        using var history = await HistoryAsync(new AppWorld());
        pickers.Results.Enqueue(target);

        await history.SaveSupportLogCommand.ExecuteAsync(source);

        Assert.Equal(["save run.ndjson .ndjson"], pickers.Requests);
        Assert.Equal("{}", await File.ReadAllTextAsync(target, TestContext.Current.CancellationToken));
        Directory.Delete(folder, true);
    }

    [Fact]
    public async Task ASavePickerThatFailsShowsTheErrorInsteadOfFaultingTheCommand()
    {
        var model = await new AppWorld().SignedInAsync();
        using var history = new HistoryViewModel(model, pickers, dialogs, files);
        pickers.SaveFailure = new IOException("the chosen location has no local path");

        await history.SaveSupportLogCommand.ExecuteAsync(Path.Combine(Path.GetTempPath(), "run.ndjson"));

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorLocalProblem, "the chosen location has no local path"), model.LastError);
        Assert.Null(history.SaveSupportLogCommand.ExecutionTask?.Exception);
    }

    [Fact]
    public async Task ARestoreTargetTheAppCannotUseShowsTheErrorAndRestoresNothing()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        using var history = new HistoryViewModel(model, pickers, dialogs, files) { IsRestoreResultOpen = true };
        pickers.PickFailure = new IOException("file:///run/user/1000/doc/1a2b3c/Restored");

        await history.RestoreCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorLocalProblem, "file:///run/user/1000/doc/1a2b3c/Restored"), model.LastError);
        Assert.Null(history.RestoreCommand.ExecutionTask?.Exception);
        Assert.Null(model.Activity);
        Assert.Empty(world.Engine.FolderRestores);
        Assert.Empty(world.Engine.SelectionRestores);
        Assert.True(history.IsRestoreResultOpen);
    }

    [Fact]
    public async Task ASnapshotsWarningsOpenInTheWarningsDialog()
    {
        using var history = await HistoryAsync(new AppWorld());

        await history.ShowWarningsCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, new BackupWarnings([new BackupWarning(@"C:\a", "denied")], 3), true));

        Assert.Equal(["warnings 3"], dialogs.Shown);
    }

    [Fact]
    public async Task ASessionRejectedAtStartupShowsTheSignedOutStateAndListsNothing()
    {
        var world = new AppWorld();
        world.Account.Me = () => Task.FromException<AuthInfo>(AppWorld.Unauthorized());
        var model = world.Model();
        await model.StartAsync();
        using var history = new HistoryViewModel(model, pickers, dialogs, files);
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new EngineException(EngineError.NotLoggedIn)));

        Assert.True(history.ShowsSignedOut);
        Assert.False(history.ShowsSnapshotsLoading);
        Assert.False(history.ShowsSnapshotsFailed);
        Assert.False(history.CanRefreshSnapshots);

        await history.RefreshCommand.ExecuteAsync(null);

        Assert.Single(world.Engine.PendingSnapshots);
        Assert.True(history.ShowsSignedOut);
    }

    [Fact]
    public async Task ASessionRejectedWhileRefreshingShowsTheSignedOutStateInsteadOfTheFailure()
    {
        var world = new AppWorld();
        using var history = await HistoryAsync(world);
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.Unauthorized()));

        await history.RefreshCommand.ExecuteAsync(null);

        Assert.True(history.ShowsSignedOut);
        Assert.False(history.ShowsSnapshotsLoading);
        Assert.False(history.ShowsSnapshotsFailed);
        Assert.False(history.CanRefreshSnapshots);
    }

    [Fact]
    public async Task SigningInAgainAfterTheSessionWasRejectedListsTheBackups()
    {
        var world = new AppWorld();
        using var history = await HistoryAsync(world);
        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(AppWorld.Unauthorized()));
        await history.RefreshCommand.ExecuteAsync(null);
        world.Engine.SnapshotList = [Snapshot];

        await history.Model.StartLoginAsync();

        Assert.False(history.ShowsSignedOut);
        Assert.True(history.HasSnapshots);
        Assert.True(history.CanRefreshSnapshots);
    }

    [Theory]
    [InlineData("disk-snapshot-partial", true)]
    [InlineData("disk-snapshot", false)]
    [InlineData("beta", false)]
    public void APartlySnapshottedBackupSaysSomeFoldersWereReadAsTheyAre(string tag, bool partial)
    {
        var item = new SnapshotItem(Snapshot with { Tags = [tag] }, true, true, null, true);

        Assert.Equal(partial, item.IsPartialDiskSnapshot);
        Assert.Equal(partial ? Text.HistoryPartialSnapshot : string.Empty, item.DiskSnapshotTooltip);
    }
}
