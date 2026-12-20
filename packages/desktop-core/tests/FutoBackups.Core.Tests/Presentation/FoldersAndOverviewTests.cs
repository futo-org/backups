using System.Globalization;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Presentation;

public class FoldersAndOverviewTests
{
    private readonly FakePickers pickers = new();
    private readonly FakeDialogs dialogs = new();
    private readonly FakeFiles files = new();

    private async Task<FoldersViewModel> FoldersAsync(AppWorld world) =>
        new(await world.SignedInAsync(), new FakeKnownFolders(world.Platform.Home, world.Platform.Desktop.PathStyle), pickers, dialogs, files);

    [Fact]
    public async Task PickedFoldersAndFilesAreBackedUpOrExcluded()
    {
        var world = new AppWorld();
        using var folders = await FoldersAsync(world);
        pickers.Results.Enqueue(@"C:\Users\test\Music");
        pickers.Results.Enqueue(@"C:\Users\test\Music\Old");
        pickers.Results.Enqueue(@"C:\Users\test\Music\big.iso");

        await folders.AddFolderCommand.ExecuteAsync(null);
        await folders.ExcludeFolderCommand.ExecuteAsync(null);
        await folders.ExcludeFileCommand.ExecuteAsync(null);

        Assert.Equal(["folders", "folder", "file"], pickers.Requests);
        Assert.Contains(@"C:\Users\test\Music", folders.Model.Config.Folders);
        Assert.True(folders.Model.IsExcludedPath(@"C:\Users\test\Music\Old"));
        Assert.True(folders.Model.IsExcludedPath(@"C:\Users\test\Music\big.iso"));
    }

    [Fact]
    public async Task PickedFoldersAreNormalizedOnceWithoutTheCallingSynchronizationContext()
    {
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Linux;
        var calls = 0;
        SynchronizationContext? normalizationContext = null;
        world.Platform.NormalizeFolders = paths =>
        {
            calls++;
            normalizationContext = SynchronizationContext.Current;
            Assert.Equal("/home/test/Music", Assert.Single(paths));
            return ["/mnt/data/Music"];
        };

        using var folders = await FoldersAsync(world);
        pickers.FolderBatches.Enqueue(["/home/test/Music"]);
        var originalContext = SynchronizationContext.Current;
        Task adding;
        try
        {
            SynchronizationContext.SetSynchronizationContext(new SynchronizationContext());
            adding = folders.AddFolderCommand.ExecuteAsync(null);
        }
        finally
        {
            SynchronizationContext.SetSynchronizationContext(originalContext);
        }

        await adding;

        Assert.Equal(1, calls);
        Assert.Null(normalizationContext);
        Assert.Contains("/mnt/data/Music", folders.Model.Config.Folders);
    }

    [Fact]
    public async Task AFolderExcludedDuringNormalizationIsNotAdded()
    {
        const string music = @"C:\Users\test\Music";
        var world = new AppWorld();
        using var folders = await FoldersAsync(world);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var release = new ManualResetEventSlim();
        var timeout = TimeSpan.FromSeconds(10);
        var cancellation = TestContext.Current.CancellationToken;
        world.Platform.NormalizeFolders = paths =>
        {
            started.SetResult();
            if (!release.Wait(timeout, cancellation)) throw new TimeoutException();
            return [.. paths];
        };
        pickers.FolderBatches.Enqueue([music]);
        pickers.Results.Enqueue(music);

        var adding = folders.AddFolderCommand.ExecuteAsync(null);
        try
        {
            await started.Task.WaitAsync(timeout, cancellation);
            await folders.ExcludeFolderCommand.ExecuteAsync(null).WaitAsync(timeout, cancellation);
        }
        finally
        {
            release.Set();
        }

        await adding.WaitAsync(timeout, cancellation);
        Assert.True(folders.Model.IsExcludedPath(music));
        Assert.DoesNotContain(music, folders.Model.Config.Folders);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorFolderExcluded, music), folders.Model.LastError);
    }

    [Fact]
    public async Task APickedExclusionIsAddedInEverySpellingTheFrontEndGivesForTheBackedUpFolders()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var asked = new List<(string Path, IReadOnlyList<string> Folders)>();
        Task<IReadOnlyList<string>> Spellings(string path, IReadOnlyList<string> backedUp)
        {
            asked.Add((path, backedUp));
            return Task.FromResult<IReadOnlyList<string>>([path, path.Replace(@"C:\Users\test", @"D:\Mirror", StringComparison.Ordinal)]);
        }

        using var folders = new FoldersViewModel(model, new FakeKnownFolders(world.Platform.Home, world.Platform.Desktop.PathStyle), pickers, dialogs, files, Spellings);
        pickers.Results.Enqueue(@"C:\Users\test\Documents\Private");
        pickers.Results.Enqueue(@"C:\Users\test\Documents\secret.txt");

        await folders.ExcludeFolderCommand.ExecuteAsync(null);
        await folders.ExcludeFileCommand.ExecuteAsync(null);

        Assert.Equal([@"C:\Users\test\Documents\Private", @"C:\Users\test\Documents\secret.txt"], asked.Select(question => question.Path));
        Assert.All(asked, question => Assert.Equal(model.Config.Folders, question.Folders));
        Assert.True(model.IsExcludedPath(@"C:\Users\test\Documents\Private"));
        Assert.True(model.IsExcludedPath(@"D:\Mirror\Documents\Private"));
        Assert.True(model.IsExcludedPath(@"C:\Users\test\Documents\secret.txt"));
        Assert.True(model.IsExcludedPath(@"D:\Mirror\Documents\secret.txt"));
    }

    [Fact]
    public async Task AnExclusionPickerThatFailsShowsTheErrorInsteadOfFaultingTheCommand()
    {
        using var folders = await FoldersAsync(new AppWorld());
        pickers.PickFailure = new IOException("sftp://nas/photos");

        await folders.ExcludeFolderCommand.ExecuteAsync(null);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorLocalProblem, "sftp://nas/photos"), folders.Model.LastError);
        folders.Model.LastError = null;
        await folders.ExcludeFileCommand.ExecuteAsync(null);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorLocalProblem, "sftp://nas/photos"), folders.Model.LastError);
        Assert.Null(folders.ExcludeFolderCommand.ExecutionTask?.Exception);
        Assert.Null(folders.ExcludeFileCommand.ExecutionTask?.Exception);
        Assert.Equal(["folder", "file"], pickers.Requests);
    }

    [Fact]
    public async Task AFolderIsShownInTheFileManagerAndExclusionsInTheirDialog()
    {
        using var folders = await FoldersAsync(new AppWorld());

        await folders.ShowInExplorerCommand.ExecuteAsync(folders.Folders[0]);
        await folders.ShowExclusionsCommand.ExecuteAsync(null);

        Assert.Equal([@"open C:\Users\test\Documents"], files.Calls);
        Assert.Equal(["exclusions"], dialogs.Shown);
    }

    [Theory]
    [InlineData("windows", @"C:\Users\test\Documents", "Documents")]
    [InlineData("unix", "/home/test/back\\slash", "back\\slash")]
    public async Task FoldersAreNamedTheWayTheirSystemSplitsPaths(string style, string path, string name)
    {
        var world = new AppWorld();
        world.Platform.Desktop = style == "windows" ? DesktopPlatform.Windows : DesktopPlatform.Linux;
        using var folders = await FoldersAsync(world);

        folders.Model.UpdateConfig(config => config with { Folders = [path] });

        Assert.Equal(name, Assert.Single(folders.Folders).Name);
    }

    [Theory]
    [InlineData("not a schedule", StatusTint.Critical)]
    [InlineData("0 3 * * *", StatusTint.Neutral)]
    public async Task ACustomScheduleExplainsAProblemInTheCriticalTint(string cron, StatusTint tint)
    {
        using var overview = new OverviewViewModel(await new AppWorld().SignedInAsync(), dialogs);

        overview.CronDraft = cron;

        Assert.Equal(tint, overview.CronMessageTint);
    }

    [Theory]
    [InlineData("0 0 30 2 *", nameof(Text.ScheduleCronNeverRuns))]
    [InlineData("*/10 * * * *", nameof(Text.ScheduleCronTooFrequent))]
    public async Task ASavedCustomScheduleSaysWhenItNeverRunsOrRunsTooOftenAfterARestart(string cron, string key)
    {
        var world = new AppWorld();
        var saved = await world.SignedInAsync();
        saved.SetSchedule(Schedule.Custom(cron));
        await saved.FlushConfigAsync();

        using var overview = new OverviewViewModel(await world.SignedInAsync(), dialogs);

        Assert.Equal((Text.ResourceManager.GetString(key, CultureInfo.CurrentCulture), StatusTint.Neutral, true), (overview.CronMessage, overview.CronMessageTint, overview.HasCronMessage));
    }

    [Fact]
    public async Task ACustomScheduleThatNeverRunsListsNoRunsAndItsNextBackupIsNever()
    {
        var world = new AppWorld();
        var saved = await world.SignedInAsync();
        saved.SetSchedule(Schedule.Custom("0 0 30 2 *"));
        await saved.FlushConfigAsync();
        var model = await world.SignedInAsync();

        using var overview = new OverviewViewModel(model, dialogs);

        Assert.Equal((string.Empty, false, Text.NextBackupNever), (overview.UpcomingRuns, overview.HasUpcomingRuns, model.NextBackupText));
    }

    [Fact]
    public async Task ARefusedCronIsExplainedUntilTheSavedScheduleChanges()
    {
        var model = await new AppWorld().SignedInAsync();
        model.SetSchedule(Schedule.Custom("0 0 30 2 *"));
        using var overview = new OverviewViewModel(model, dialogs);
        var changed = new List<string?>();
        overview.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        overview.CronDraft = "not a schedule";
        var refused = (model.Config.Schedule.Cron, overview.CronMessage, overview.CronMessageTint, changed.Contains(nameof(OverviewViewModel.CronMessage)));
        model.SetSchedule(Schedule.Custom("*/10 * * * *"));
        var replaced = (overview.CronMessage, overview.CronMessageTint);
        model.SetSchedule(Schedule.Custom("0 0 30 2 *"));

        Assert.Equal(("0 0 30 2 *", Text.ScheduleCronInvalid, StatusTint.Critical, true), refused);
        Assert.Equal((Text.ScheduleCronTooFrequent, StatusTint.Neutral), replaced);
        Assert.Equal((Text.ScheduleCronNeverRuns, StatusTint.Neutral), (overview.CronMessage, overview.CronMessageTint));
    }

    [Fact]
    public async Task TheSavedCronIsExplainedOnlyWhileTheScheduleIsCustom()
    {
        var model = await new AppWorld().SignedInAsync();
        model.SetSchedule(Schedule.Daily(3, 0) with { Cron = "0 0 30 2 *" });
        using var overview = new OverviewViewModel(model, dialogs);
        var daily = overview.HasCronMessage;

        overview.ScheduleIndex = (int)ScheduleKind.Custom;

        Assert.Equal((false, Text.ScheduleCronNeverRuns), (daily, overview.CronMessage));
    }

    [Fact]
    public async Task TheNextBackupTimeIsNotOfferedWhileASignInOrTheKeyIsNeeded()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        model.Tick();
        using var overview = new OverviewViewModel(model, dialogs);
        var keyWorld = new AppWorld();
        keyWorld.Engine.StoredKey = null;
        var missingKey = await keyWorld.SignedInAsync();
        missingKey.Tick();
        using var missingKeyOverview = new OverviewViewModel(missingKey, dialogs);
        Assert.NotEmpty(overview.NextBackupTooltip);
        var rejected = new TaskCompletionSource<IReadOnlyList<Snapshot>>();
        rejected.SetException(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));
        world.Engine.PendingSnapshots.Enqueue(rejected);

        await model.RefreshSnapshotsAsync();

        Assert.False(model.HasSession);
        Assert.NotNull(model.NextRun);
        Assert.Equal(string.Empty, overview.NextBackupTooltip);
        Assert.NotNull(missingKey.NextRun);
        Assert.Equal(string.Empty, missingKeyOverview.NextBackupTooltip);
    }

    [Fact]
    public async Task EditingACustomScheduleKeepsTheWeeklyDayAndTime()
    {
        var model = await new AppWorld().SignedInAsync();
        model.SetSchedule(Schedule.Weekly(DayOfWeek.Tuesday, 9, 30));
        using var overview = new OverviewViewModel(model, dialogs);

        overview.ScheduleIndex = (int)ScheduleKind.Custom;
        overview.CronDraft = "15 2 * * *";
        overview.ScheduleIndex = (int)ScheduleKind.Weekly;

        Assert.Equal(Schedule.Weekly(DayOfWeek.Tuesday, 9, 30) with { Cron = "15 2 * * *" }, model.Config.Schedule);
    }

    [Fact]
    public async Task TheLastRunsWarningsAndCloudOnlyFilesOpenTheirDialogs()
    {
        var model = await new AppWorld().SignedInAsync();
        var at = DateTimeOffset.Parse("2026-11-20T12:00:00Z", CultureInfo.InvariantCulture);
        model.UpdateConfig(config => config with
        {
            LastRun = new RunRecord
            {
                StartedAt = at,
                FinishedAt = at,
                Status = BackupStatus.Warn,
                Warnings = new BackupWarnings([new BackupWarning(@"C:\a", "denied")], 2),
                CloudOnlySkipped = new CloudOnlySkip(4, 10, [@"C:\b"]),
            },
        });
        using var overview = new OverviewViewModel(model, dialogs);

        await overview.ShowWarningsCommand.ExecuteAsync(null);
        await overview.ShowCloudOnlyCommand.ExecuteAsync(null);

        Assert.Equal(["warnings 2", "cloud-only 4"], dialogs.Shown);
    }

    [Fact]
    public async Task TheSummaryOfTheLastBackupStaysOnTheOverviewUntilTheNextRun()
    {
        var world = new AppWorld();
        var next = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => Task.FromResult(new RunRecord { Status = BackupStatus.Complete, FilesProcessed = 12, BytesProcessed = 5000, FilesNew = 3, DataAdded = 1200 });
        var model = await world.SignedInAsync();
        using var overview = new OverviewViewModel(model, dialogs);
        var changed = new List<string?>();
        overview.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        model.BackUpNow();
        await Task.Yield();

        Assert.Equal("12 items · 5 KB · 3 new files · 1 KB added", overview.LastResultDetail);
        Assert.True(overview.HasLastResultDetail);
        Assert.Contains(nameof(OverviewViewModel.LastResultDetail), changed);

        world.Engine.Backup = _ => next.Task;
        model.BackUpNow();

        Assert.Equal(string.Empty, overview.LastResultDetail);
        Assert.False(overview.HasLastResultDetail);

        next.SetResult(new RunRecord { Status = BackupStatus.Failed, Message = "connect failed" });
        await Task.Yield();

        Assert.Null(model.Activity);
        Assert.Equal(string.Empty, overview.LastResultDetail);
    }

    [Theory]
    [InlineData(BackupStatus.Warn, "7 items")]
    [InlineData(BackupStatus.Cancelled, "")]
    [InlineData(BackupStatus.Incomplete, "")]
    [InlineData(BackupStatus.Failed, "")]
    public async Task OnlyABackupThatFinishedShowsItsSummary(BackupStatus status, string detail)
    {
        var model = await new AppWorld().SignedInAsync();
        model.UpdateConfig(config => config with { LastRun = new RunRecord { Status = status, FilesProcessed = 7 } });
        using var overview = new OverviewViewModel(model, dialogs);

        Assert.Equal(detail, overview.LastResultDetail);
    }

    [Fact]
    public async Task TheSummaryOfTheLastBackupEndsWithTheFilesItResumedFromAnInterruptedBackup()
    {
        var model = await new AppWorld().SignedInAsync();
        model.UpdateConfig(config => config with
        {
            LastRun = new RunRecord { Status = BackupStatus.Complete, FilesProcessed = 12, BytesProcessed = 5000, FilesNew = 3, DataAdded = 1200, FilesResumed = 2, BytesResumed = 3000 },
        });
        using var overview = new OverviewViewModel(model, dialogs);

        Assert.Equal("12 items · 5 KB · 3 new files · 1 KB added · 2 files (3 KB) resumed from the interrupted backup", overview.LastResultDetail);
    }

    [Theory]
    [InlineData("windows", @"C:\Users\Sam\Pictures", "/C/Users/Sam/Pictures", @"C:\Users\Sam\Pictures")]
    [InlineData("unix", "/home/sam/Pictures", "/home/sam/Pictures", "/home/sam/Pictures")]
    public async Task TheSnapshotBrowserListsRootsAndPathsInTheSystemsStyle(string style, string root, string tree, string shown)
    {
        var world = new AppWorld();
        world.Platform.Desktop = style == "windows" ? DesktopPlatform.Windows : DesktopPlatform.Linux;
        var model = await world.SignedInAsync();
        var snapshot = new Snapshot("snap-1", "snap-1", DateTimeOffset.Now, [root], "test-pc", [], null, null, null);

        using var browser = new SnapshotBrowserViewModel(snapshot, model);

        var row = Assert.Single(browser.Rows);
        Assert.Equal((tree, shown), (row.Entry.Path, row.DisplayPath));
    }

    [Fact]
    public async Task TheBrowsersDefaultButtonIsRestoreOnlyOnceSomethingIsChosen()
    {
        var model = await new AppWorld().SignedInAsync();
        var snapshot = new Snapshot("snap-1", "snap-1", DateTimeOffset.Now, [@"C:\Users\Sam\Pictures"], "test-pc", [], null, null, null);
        using var browser = new SnapshotBrowserViewModel(snapshot, model);

        var before = browser.DefaultButton;
        browser.Rows[0].IsIncluded = true;

        Assert.Equal((FutoBackups.Presentation.DialogButton.None, FutoBackups.Presentation.DialogButton.Primary), (before, browser.DefaultButton));
        Assert.Equal([new SnapshotEntry("Pictures", "/C/Users/Sam/Pictures", ResticNodeKind.Directory)], browser.SelectedEntries);
    }

    [Fact]
    public async Task EveryFolderPickedAtOnceIsBackedUp()
    {
        var world = new AppWorld();
        using var folders = await FoldersAsync(world);
        pickers.FolderBatches.Enqueue([@"C:\Users\test\Music", @"C:\Users\test\Videos"]);

        await folders.AddFolderCommand.ExecuteAsync(null);

        Assert.Contains(@"C:\Users\test\Music", folders.Model.Config.Folders);
        Assert.Contains(@"C:\Users\test\Videos", folders.Model.Config.Folders);
    }

    [Fact]
    public async Task ABuiltInExclusionIsNamedTheWayTheExclusionListNamesIt()
    {
        using var folders = await FoldersAsync(new AppWorld());

        var item = folders.BuiltInExclusions[0];

        Assert.Equal(folders.Model.ExclusionLabel(item.Pattern), item.Label);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.FoldersStopExcludingName, item.Label), item.RemoveLabel);
    }
}
