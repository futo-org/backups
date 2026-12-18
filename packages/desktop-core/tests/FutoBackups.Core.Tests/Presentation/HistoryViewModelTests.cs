using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Core.Util;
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

    [Fact]
    public void ABackupThatCompletedWithAMessageIsShownWithAWarning()
    {
        var item = RunItem.From(new RunEntry(RunKind.Backup, BackupStatus.Complete, At, At.AddMinutes(4), "Could not delete old snapshots: Fatal: repository is locked"));

        Assert.Equal(StatusIcon.Warning, item.Icon);
        Assert.Equal(Text.StatusBackedUpWithWarnings, item.Title);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(750)]
    public void AnInterruptedBackupDoesNotClaimItTookNoTime(int milliseconds)
    {
        var item = RunItem.From(new RunEntry(RunKind.Backup, BackupStatus.Incomplete, At, At.AddMilliseconds(milliseconds)));

        Assert.Equal(Format.Absolute(At), item.Detail);
        Assert.DoesNotContain(string.Format(CultureInfo.CurrentCulture, Text.RunSeconds, 0), item.Detail);
    }

    [Fact]
    public async Task ACleanUpIsListedAsASecondRowWithItsOwnResultAndDuration()
    {
        var message = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, "Fatal: repository is locked");
        var model = await new AppWorld().SignedInAsync();
        model.UpdateConfig(config => config with
        {
            Runs = [new RunEntry(RunKind.Backup, BackupStatus.Complete, At, At.AddMinutes(5), message) { CleanUp = new CleanUpOutcome(BackupStatus.Failed, At.AddMinutes(4), At.AddMinutes(4).AddSeconds(42), message) }],
        });
        using var history = new HistoryViewModel(model, pickers, dialogs, files);

        Assert.Equal([Text.HistoryCleanUpFailed, Text.StatusBackedUpWithWarnings], history.Runs.Select(run => run.Title));
        Assert.Equal([StatusIcon.Cross, StatusIcon.Warning], history.Runs.Select(run => run.Icon));
        Assert.Equal(string.Join(" · ", Format.Absolute(At.AddMinutes(4)), string.Format(CultureInfo.CurrentCulture, Text.RunSeconds, 42), message), history.Runs[0].Detail);
        Assert.Equal(string.Join(" · ", Format.Absolute(At), string.Format(CultureInfo.CurrentCulture, Text.RunMinutes, 5)), history.Runs[1].Detail);

        history.RunFilterIndex = 1;
        Assert.True(history.HasNoRuns);
        history.RunFilterIndex = 2;
        Assert.Equal([Text.StatusBackedUpWithWarnings], history.Runs.Select(run => run.Title));
        history.RunFilterIndex = 3;
        Assert.Equal([Text.HistoryCleanUpFailed], history.Runs.Select(run => run.Title));
    }

    [Fact]
    public async Task ACleanUpKeepsTheSupportLogAndCodeWhenFilteredOrSearched()
    {
        const string message = "Could not delete old snapshots: Fatal: repository is locked";
        var world = new AppWorld();
        var logPath = Path.Combine(Path.GetDirectoryName(world.ConfigFile)!, "run.ndjson");
        await File.WriteAllTextAsync(logPath, "{}", TestContext.Current.CancellationToken);
        var model = await world.SignedInAsync();
        var backup = new RunEntry(RunKind.Backup, BackupStatus.Complete, At, At.AddMinutes(5), message, logPath, "ABC123")
        {
            CleanUp = new CleanUpOutcome(BackupStatus.Failed, At.AddMinutes(4), At.AddMinutes(4).AddSeconds(42), message),
        };
        model.UpdateConfig(config => config with { Runs = [backup] });
        using var history = new HistoryViewModel(model, pickers, dialogs, files);

        Assert.Equal([logPath, logPath], history.Runs.Select(run => run.SupportLog));

        history.RunFilterIndex = 3;
        var cleanUp = Assert.Single(history.Runs);
        Assert.Equal(Text.HistoryCleanUpFailed, cleanUp.Title);
        Assert.Equal(logPath, cleanUp.SupportLog);
        Assert.True(cleanUp.HasSupportLog);
        Assert.Equal("ABC123", cleanUp.SupportCode);

        history.RunFilterIndex = 0;
        history.RunQuery = message;
        Assert.Equal(cleanUp, Assert.Single(history.Runs));
    }

    [Fact]
    public async Task AScheduledBackupHeldBackByItsConditionsIsListedAsWaiting()
    {
        var world = new AppWorld();
        world.Platform.MachineNow = new MachineState(false, true, OnMeteredConnection: false, true, []);
        var model = await world.SignedInAsync();
        var anchor = DateTimeOffset.Now.AddHours(-3);
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true }, Schedule = Schedule.Hourly, ScheduleAnchor = anchor, LastRun = null });
        using var history = new HistoryViewModel(model, pickers, dialogs, files);

        model.Tick();

        var waiting = history.Runs[0];
        Assert.Equal("Waiting for power", waiting.Title);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.HistoryDueSince, Format.Relative(anchor.AddHours(1), true)), waiting.Detail);
        Assert.Equal(StatusIcon.Pause, waiting.Icon);
        Assert.False(waiting.IsRunning);

        history.RunFilterIndex = 3;
        Assert.True(history.HasNoRuns);
        history.RunFilterIndex = 0;

        world.Platform.ChangeMachine(new MachineState(true, true, OnMeteredConnection: false, true, []));
        await WaitUntilAsync(() => model.Activity is null);

        Assert.DoesNotContain(history.Runs, run => run.Title == "Waiting for power");
    }

    [Fact]
    public async Task AWaitingRowKeepsTheTimeTheBackupFirstBecameDueAndFollowsTheSearch()
    {
        var world = new AppWorld();
        world.Platform.MachineNow = new MachineState(false, true, OnMeteredConnection: false, true, []);
        var model = await world.SignedInAsync();
        var anchor = new DateTimeOffset(DateTime.Today.AddDays(-3).AddHours(1));
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true }, Schedule = Schedule.Daily(12, 0), ScheduleAnchor = anchor, LastRun = null });
        using var history = new HistoryViewModel(model, pickers, dialogs, files);

        model.Tick();

        var firstDue = new DateTimeOffset(DateTime.Today.AddDays(-3).AddHours(12));
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.HistoryDueSince, Format.Relative(firstDue, true)), history.Runs[0].Detail);
        history.RunQuery = "POWER";
        Assert.Equal("Waiting for power", history.Runs[0].Title);
        history.RunQuery = "network";
        Assert.DoesNotContain(history.Runs, run => run.Title == "Waiting for power");
    }

    [Fact]
    public async Task TheWaitingRowComesBackAsSoonAsARestoreThatSpannedATickEnds()
    {
        var world = new AppWorld();
        world.Platform.MachineNow = new MachineState(false, true, OnMeteredConnection: false, true, []);
        var restoring = new TaskCompletionSource<IReadOnlyList<string>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.Restore = () => restoring.Task;
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true }, ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });
        using var history = new HistoryViewModel(model, pickers, dialogs, files);
        model.Tick();
        Assert.Equal("Waiting for power", history.Runs[0].Title);

        model.RestoreSnapshot(model.SnapshotSource, Snapshot, @"C:\Restored");
        model.Tick();
        Assert.Empty(model.WaitingFor);

        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.CanRestore) && model.CanRestore)
            {
                finished.TrySetResult();
            }
        };
        restoring.SetResult([]);
        await finished.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        Assert.Equal("Waiting for power", history.Runs[0].Title);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheWaitingRowGoesAsSoonAsTheScheduleIsPausedOrABackupRuns(bool pauses)
    {
        var world = new AppWorld();
        world.Platform.MachineNow = new MachineState(false, true, OnMeteredConnection: false, true, []);
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { StartedAt = DateTimeOffset.Now, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Complete });
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { Conditions = new BackupConditions { Power = true }, ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });
        using var history = new HistoryViewModel(model, pickers, dialogs, files);
        model.Tick();
        Assert.Equal("Waiting for power", history.Runs[0].Title);

        if (pauses)
        {
            model.SetSchedulePaused(true);
        }
        else
        {
            model.BackUpNow();
            await WaitUntilAsync(() => model.Activity is null && model.Config.Runs is [_, ..]);
        }

        Assert.DoesNotContain(history.Runs, run => run.Title == "Waiting for power");
        Assert.Empty(model.WaitingFor);
    }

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
        await history.Model.SetRetentionAsync(RetentionPreset.Days15.Retention());
        var raised = new List<string?>();
        history.PropertyChanged += (_, args) => raised.Add(args.PropertyName);

        history.Model.UpdateConfig(config => config with { WriteOnce = true });

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.HistoryRetentionLine, Text.RetentionKeepAllSnapshots), history.RetentionLine);
        Assert.Contains(nameof(HistoryViewModel.RetentionLine), raised);
        Assert.Equal(RetentionPreset.Days15.Retention(), history.Model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task S3SnapshotsShowS3RetentionWhileTheFutoBackupIsWriteOnce()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, both: true);
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([new RemoteRepository(AppWorld.RepositoryId, "test-pc", true, "connection-1")]);
        using var history = await HistoryAsync(world);
        await history.Model.SetRetentionAsync(RetentionPreset.Days15.Retention());
        history.Model.UpdateConfig(config => config with { WriteOnce = true });

        history.Model.ChooseSnapshotSource(BackupDestination.S3);

        Assert.Equal(BackupDestination.S3, history.Model.SnapshotSource);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.HistoryRetentionLine, RetentionPreset.Days15.Retention().Summary), history.RetentionLine);

        history.Model.ChooseSnapshotSource(BackupDestination.Futo);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.HistoryRetentionLine, Text.RetentionKeepAllSnapshots), history.RetentionLine);
    }

    [Fact]
    public async Task WithOnlyS3StorageTheSnapshotListLoadsAndRefreshesWithoutSigningIn()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, signedIn: false);
        var listing = new TaskCompletionSource<IReadOnlyList<Snapshot>>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.PendingSnapshots.Enqueue(listing);
        var model = world.Model();
        var starting = model.StartAsync();
        using var history = new HistoryViewModel(model, pickers, dialogs, files);

        Assert.False(model.HasSession);
        Assert.True(history.ShowsSnapshotsLoading);
        Assert.False(history.ShowsSignedOut);

        listing.SetResult([]);
        await starting;
        await WaitUntilAsync(() => model.SnapshotsLoad == SnapshotsLoad.Loaded);

        Assert.True(history.ShowsSnapshotsEmpty);
        Assert.False(history.ShowsSignedOut);
        Assert.True(history.CanRefreshSnapshots);

        world.Engine.PendingSnapshots.Enqueue(AppWorld.FailedListing(new EngineException(EngineError.Restic, "Fatal: unable to open repository", 1)));
        await history.RefreshCommand.ExecuteAsync(null);

        Assert.True(history.ShowsSnapshotsFailed);
        Assert.False(history.ShowsSignedOut);
        Assert.True(history.CanRefreshSnapshots);

        world.Engine.SnapshotList = [Snapshot];
        await history.RefreshCommand.ExecuteAsync(null);

        Assert.True(history.HasSnapshots);
        Assert.Equal([model.Config.RepositoryFor(BackupDestination.S3)], world.Engine.SnapshotRepositories.Distinct());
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
    public async Task ASelectionBrowsedInFutoBackupsIsRestoredFromThereAfterTheShownBackupChanges()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, both: true);
        var restored = new TaskCompletionSource();
        world.Engine.Restore = () =>
        {
            restored.TrySetResult();
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        dialogs.Browsed = [new SnapshotEntry("a.txt", "/C/Users/test/Documents/a.txt", ResticNodeKind.File)];
        using var history = await HistoryAsync(world);
        dialogs.WhileBrowsing = () => history.Model.ChooseSnapshotSource(BackupDestination.S3);
        pickers.Results.Enqueue(@"C:\Restored");

        await history.BrowseCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));

        await restored.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal([BackupDestination.Futo], dialogs.BrowsedFrom);
        Assert.Equal(BackupDestination.S3, history.Model.SnapshotSource);
        Assert.Equal([BackupDestination.Futo], world.Engine.RestoredFrom);
    }

    [Fact]
    public async Task ASelectionBrowsedInFutoBackupsIsNotRestoredFromS3AfterSigningOut()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, both: true);
        dialogs.Browsed = [new SnapshotEntry("a.txt", "/C/Users/test/Documents/a.txt", ResticNodeKind.File)];
        using var history = await HistoryAsync(world);
        dialogs.WhileBrowsing = history.Model.Logout;
        pickers.Results.Enqueue(@"C:\Restored");

        await history.BrowseCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));

        Assert.Equal(BackupDestination.S3, history.Model.SnapshotSource);
        Assert.Empty(world.Engine.RestoredFrom);
        Assert.Equal(Text.ErrorNoRepositoryYet, history.Model.LastError);
    }

    [Fact]
    public async Task ASnapshotRestoredFromFutoBackupsStaysThereWhileTheFolderIsPicked()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, both: true);
        var restored = new TaskCompletionSource();
        world.Engine.Restore = () =>
        {
            restored.TrySetResult();
            return Task.FromResult<IReadOnlyList<string>>([]);
        };
        using var history = await HistoryAsync(world);
        var picking = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        pickers.Pending = picking.Task;

        var restoring = history.RestoreCommand.ExecuteAsync(new SnapshotItem(Snapshot, true, true, null, true));
        history.Model.ChooseSnapshotSource(BackupDestination.S3);
        picking.SetResult(@"C:\Restored");
        await restoring;

        await restored.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal([BackupDestination.Futo], world.Engine.RestoredFrom);
    }

    [Fact]
    public async Task TheSnapshotBrowserKeepsListingTheBackupItWasOpenedOn()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, both: true);
        using var history = await HistoryAsync(world);
        using var browser = new SnapshotBrowserViewModel(Snapshot, BackupDestination.Futo, history.Model);

        history.Model.ChooseSnapshotSource(BackupDestination.S3);
        browser.Open(browser.Rows.Single().Entry);
        await WaitUntilAsync(() => !browser.IsLoading);

        Assert.Equal([BackupDestination.Futo], world.Engine.ListedFrom);
        Assert.Null(browser.Failure);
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

    [Fact]
    public async Task GreyedRestoreButtonsSayWhatIsRunningUntilItFinishes()
    {
        var world = new AppWorld();
        var finish = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => finish.Task;
        world.Engine.SnapshotList = [Snapshot];
        using var history = await HistoryAsync(world);
        await history.Model.RefreshSnapshotsAsync();
        using var browser = new SnapshotBrowserViewModel(Snapshot, history.Model.SnapshotSource, history.Model);
        var announced = new List<string?>();
        browser.PropertyChanged += (_, args) => announced.Add(args.PropertyName);

        history.Model.BackUpNow();
        var busy = history.SnapshotDays.Single().Snapshots.Single();
        var busyBrowserHelp = browser.RestoreHelp;
        finish.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await WaitUntilAsync(() => history.Model.Activity is null);
        var idle = history.SnapshotDays.Single().Snapshots.Single();

        Assert.False(busy.CanRestore);
        Assert.Equal(Text.ErrorBackupRunning, busy.RestoreHelp);
        Assert.Equal($"{busy.TimeTooltip}. {Text.ErrorBackupRunning}", busy.RestoreDescription);
        Assert.Equal(Text.ErrorBackupRunning, busyBrowserHelp);
        Assert.True(idle.CanRestore);
        Assert.Null(idle.RestoreHelp);
        Assert.Equal(idle.TimeTooltip, idle.RestoreDescription);
        Assert.Null(browser.RestoreHelp);
        Assert.Contains(nameof(SnapshotBrowserViewModel.RestoreHelp), announced);
    }

    [Fact]
    public async Task RestoreButtonsSayWhyTheyAreGreyedAsSoonAsDeletingTheBackupStarts()
    {
        var world = new AppWorld();
        world.Engine.SnapshotList = [Snapshot];
        using var history = await HistoryAsync(world);
        await history.Model.RefreshSnapshotsAsync();
        world.Account.Me = () => new TaskCompletionSource<AuthInfo>().Task;
        using var browser = new SnapshotBrowserViewModel(Snapshot, history.Model.SnapshotSource, history.Model);
        var shown = new List<string?>();
        browser.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(SnapshotBrowserViewModel.RestoreHelp))
            {
                shown.Add(browser.RestoreHelp);
            }
        };
        var items = new List<SnapshotItem>();
        history.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(HistoryViewModel.SnapshotDays))
            {
                items.Add(history.SnapshotDays.Single().Snapshots.Single());
            }
        };

        history.Model.StartBackupDeletion();

        Assert.Equal(Text.ErrorOperationRunning, shown.FirstOrDefault());
        var greyed = items.First();
        Assert.Equal((false, Text.ErrorOperationRunning), (greyed.CanRestore, greyed.RestoreHelp));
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
