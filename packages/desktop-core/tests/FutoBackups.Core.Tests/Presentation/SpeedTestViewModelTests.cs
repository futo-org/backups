using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Core.Tests.SpeedTests;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Core.Tests.Presentation;

public sealed class SpeedTestViewModelTests
{
    private readonly FakeDialogs dialogs = new();

    private static AppWorld World(params SpeedTestResult[] saved) => new()
    {
        Account =
        {
            Me = () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", SpeedTestSamples.ConnectionId, new Dictionary<string, bool> { [AuthInfo.SpeedTest] = true })),
            SpeedTests = () => Task.FromResult<IReadOnlyList<SpeedTestResult>>(saved),
        },
    };

    private async Task<SpeedTestViewModel> ShownAsync(AppModel model)
    {
        var speed = new SpeedTestViewModel(model, dialogs);
        await speed.RefreshAsync();
        return speed;
    }

    private static async Task<T> Next<T>(TaskCompletionSource<T> source) => await source.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

    [Fact]
    public async Task WithoutTheFeatureNothingShows()
    {
        var model = await new AppWorld().SignedInAsync();
        using var speed = await ShownAsync(model);

        Assert.False(speed.IsOffered);
        Assert.False(speed.HasResult);
        Assert.False(speed.StartOrCancelCommand.CanExecute(null));
    }

    [Fact]
    public async Task OpeningSettingsNoticesThatTheFeatureIsNowOn()
    {
        var world = World(SpeedTestSamples.Result());
        var switchedOn = world.Account.Me;
        world.Account.Me = () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", SpeedTestSamples.ConnectionId));
        var model = await world.SignedInAsync();
        Assert.False(model.OffersSpeedTest);
        world.Account.Me = switchedOn;

        using var speed = await ShownAsync(model);

        Assert.True(speed.IsOffered);
        Assert.True(speed.HasResult);
    }

    [Fact]
    public async Task ASavedResultShowsEachCountWithTheCurrentSettingMarked()
    {
        var world = World(SpeedTestSamples.Result());
        var model = await world.SignedInAsync();
        model.SetUploadConnections(16);
        using var speed = await ShownAsync(model);

        Assert.True(speed.HasResult);
        Assert.Equal("412 Mbps", speed.UploadSpeed);
        Assert.Equal("1+ Gbps", speed.DownloadSpeed);
        Assert.Equal([new SpeedTestRow(4, "94 Mbps", "7.4 Mbps", false), new SpeedTestRow(16, "412 Mbps", "1+ Gbps", true)], speed.Rows);
        Assert.Equal("Upload 412 Mbps, download 1+ Gbps. Latency 23 ms, jitter 1.4 ms. Latency 85 ms while uploading, 40 ms while downloading", speed.Summary);
        Assert.Equal("Latency 85 ms while uploading, 40 ms while downloading", speed.LoadedLatency);
        Assert.StartsWith("Last tested: ", speed.TestedText, StringComparison.Ordinal);
        Assert.False(speed.IsAutomaticResult);
        Assert.Equal("Start Test", speed.ActionLabel);
    }

    [Fact]
    public async Task ChangingTheSettingMovesTheMarkAndATestNeverChangesTheSetting()
    {
        var world = World(SpeedTestSamples.Result());
        var tested = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Engine.TestSpeed = (_, _) =>
        {
            tested.TrySetResult(0);
            return Task.FromResult(SpeedTestSamples.Result(connections: 16));
        };
        var model = await world.SignedInAsync();
        using var speed = await ShownAsync(model);
        model.SetUploadConnections(4);

        speed.StartOrCancelCommand.Execute(null);
        await Next(tested);
        await Until(() => !speed.IsActive);

        Assert.Equal([4], speed.Rows.Where(row => row.IsYourSetting).Select(row => row.Connections));
        Assert.Equal(4, model.Config.UploadConnections);
    }

    [Fact]
    public async Task AnUploadWithoutADownloadIsShownButNotShared()
    {
        var world = World(SpeedTestSamples.Result(download: "null"));
        using var speed = await ShownAsync(await world.SignedInAsync());

        Assert.Equal("Not measured", speed.DownloadSpeed);
        Assert.All(speed.Rows, row => Assert.Equal("Not measured", row.Download));
        Assert.False(speed.CanShare);
        Assert.False(speed.ShareCommand.CanExecute(null));
    }

    [Fact]
    public async Task AnAutomaticResultOffersTheFullTestInsteadOfSharing()
    {
        var world = World(SpeedTestSamples.Result("automatic"));
        using var speed = await ShownAsync(await world.SignedInAsync());

        Assert.True(speed.IsAutomaticResult);
        Assert.False(speed.CanShare);
        Assert.True(speed.StartOrCancelCommand.CanExecute(null));
    }

    [Fact]
    public async Task ATestShowsTheQueueThenTheLiveSpeedThenTheUpload()
    {
        var world = World(SpeedTestSamples.Result());
        var model = await world.SignedInAsync();
        using var speed = await ShownAsync(model);
        var report = new TaskCompletionSource<Action<SpeedTestEvent>>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource<SpeedTestResult>();
        world.Engine.TestSpeed = (onEvent, _) =>
        {
            report.SetResult(onEvent);
            return finish.Task;
        };

        speed.StartOrCancelCommand.Execute(null);

        Assert.Equal("Starting the test", speed.Status);
        Assert.Equal("Cancel", speed.ActionLabel);
        Assert.True(speed.IsPending);
        Assert.False(speed.HasResult);
        var happened = await Next(report);

        happened(new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 3, 70));
        Assert.Equal("Waiting to test your upload speed", speed.Status);
        Assert.Equal("You are number 3 in line. The wait is about 1 minute.", speed.Detail);

        happened(new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 94_000_000, 5000, 20_000));
        Assert.Equal("Testing your upload speed", speed.Status);
        Assert.Equal("94 Mbps with 8 connections", speed.Detail);
        Assert.True(speed.IsMeasuring);
        Assert.Equal(0.25, speed.Progress);

        happened(new SpeedTestEvent.Measured(SpeedTestDirection.Upload, new SpeedTestStage(8, 94_000_000), 10_000_000_000));
        happened(new SpeedTestEvent.Waiting(SpeedTestDirection.Download, null, null));
        Assert.Equal("Waiting to test your download speed", speed.Status);
        Assert.False(speed.HasDetail);
        Assert.True(speed.HasResult);
        Assert.Equal([(8, "94 Mbps", string.Empty)], speed.Rows.Select(row => (row.Connections, row.Upload, row.Download)));
        Assert.False(speed.CanShare);

        finish.SetResult(SpeedTestSamples.Result());
        await Until(() => !speed.IsActive);
        Assert.True(speed.CanShare);
    }

    [Fact]
    public async Task ARunningBackupDisablesTheTestAndSaysWhy()
    {
        var world = World();
        var model = await world.SignedInAsync();
        using var speed = await ShownAsync(model);
        var release = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => release.Task;

        model.BackUpNow();
        await Until(() => speed.IsRefused);

        Assert.False(speed.StartOrCancelCommand.CanExecute(null));
        Assert.NotEmpty(speed.Refusal);
        release.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Until(() => !speed.IsRefused);
        Assert.True(speed.StartOrCancelCommand.CanExecute(null));
    }

    [Fact]
    public async Task ATestStoppedByABackupSaysItOnce()
    {
        var world = World();
        var model = await world.SignedInAsync();
        using var speed = await ShownAsync(model);
        var testing = new TaskCompletionSource<SpeedTestResult>();
        var release = new TaskCompletionSource<RunRecord>();
        world.Engine.TestSpeed = (_, _) => testing.Task;
        world.Engine.Backup = _ =>
        {
            testing.TrySetException(new SpeedTestException(SpeedTestFailure.BackupStarted));
            return release.Task;
        };
        speed.StartOrCancelCommand.Execute(null);

        model.BackUpNow();
        await Until(() => speed.HasError);

        Assert.False(speed.IsRefused);
        Assert.False(speed.StartOrCancelCommand.CanExecute(null));
        release.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Until(() => speed.StartOrCancelCommand.CanExecute(null));
    }

    [Fact]
    public async Task AFailureShowsItsMessageUntilTheNextTest()
    {
        var world = World();
        using var speed = await ShownAsync(await world.SignedInAsync());
        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.QueueFull));

        speed.StartOrCancelCommand.Execute(null);
        await Until(() => speed.HasError);

        Assert.Equal("Too many people are waiting to test their speed. Try again later.", speed.Error);
        world.Engine.TestSpeed = (_, _) => new TaskCompletionSource<SpeedTestResult>().Task;
        speed.StartOrCancelCommand.Execute(null);
        Assert.False(speed.HasError);
    }

    [Fact]
    public async Task SharingOpensThePictureOfTheResult()
    {
        var world = World(SpeedTestSamples.Result());
        using var speed = await ShownAsync(await world.SignedInAsync());

        await speed.ShareCommand.ExecuteAsync(null);

        Assert.Equal([$"speed-test-image {SpeedTestSamples.Result().Id}"], dialogs.Shown);
    }

    [Fact]
    public async Task ThePictureIsDrawnOnceForEachThemeAndCopied()
    {
        var world = World();
        List<SpeedTestImageTheme> drawn = [];
        world.Engine.DrawSpeedTest = theme =>
        {
            drawn.Add(theme);
            return Task.FromResult<byte[]>([(byte)(theme + 7)]);
        };
        var files = new FakeFiles();
        var image = new SpeedTestImageViewModel(await world.SignedInAsync(), SpeedTestSamples.Result(), new FakePickers(), files);
        Assert.False(image.CopyCommand.CanExecute(null));

        await image.DrawAsync();
        await image.CopyCommand.ExecuteAsync(null);
        Assert.Equal("Copied", image.CopyLabel);
        image.ThemeIndex = 1;
        await image.CopyCommand.ExecuteAsync(null);
        image.ThemeIndex = 0;

        Assert.Equal("Copy", image.CopyLabel);
        Assert.Equal([7], image.Image);
        Assert.Equal([SpeedTestImageTheme.Dark, SpeedTestImageTheme.Light], drawn);
        Assert.Equal(["copy image 7", "copy image 8"], files.Calls);
        Assert.Equal("Upload 412 Mbps, download 1+ Gbps. Latency 23 ms, jitter 1.4 ms. Latency 85 ms while uploading, 40 ms while downloading", image.Description);
    }

    [Fact]
    public async Task GoingBackToColoursStillBeingDrawnDoesNotDrawThemAgain()
    {
        var world = World();
        List<SpeedTestImageTheme> drawn = [];
        var dark = new TaskCompletionSource<byte[]>();
        world.Engine.DrawSpeedTest = theme =>
        {
            drawn.Add(theme);
            return theme == SpeedTestImageTheme.Dark ? dark.Task : Task.FromException<byte[]>(new PlainMessageException("no"));
        };
        var image = new SpeedTestImageViewModel(await world.SignedInAsync(), SpeedTestSamples.Result(), new FakePickers(), new FakeFiles());

        var drawing = image.DrawAsync();
        image.ThemeIndex = (int)SpeedTestImageTheme.Light;
        await Until(() => image.HasError);
        image.ThemeIndex = (int)SpeedTestImageTheme.Dark;
        Assert.True(image.IsDrawing);
        dark.SetResult([7]);
        await drawing;
        await Until(() => image.HasImage);

        Assert.Equal([SpeedTestImageTheme.Dark, SpeedTestImageTheme.Light], drawn);
        Assert.Equal([7], image.Image);
        Assert.False(image.HasError);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AnOldSaveLeavesTheFailureOfTheNewColours(bool canSave)
    {
        var world = World();
        world.Engine.DrawSpeedTest = theme => theme == SpeedTestImageTheme.Dark ? Task.FromResult<byte[]>([7]) : Task.FromException<byte[]>(new PlainMessageException("no"));
        var folder = Directory.CreateTempSubdirectory("futo-image-").FullName;
        var pickers = new FakePickers { SaveChoice = new TaskCompletionSource<string?>() };
        var image = new SpeedTestImageViewModel(await world.SignedInAsync(), SpeedTestSamples.Result(), pickers, new FakeFiles());
        await image.DrawAsync();

        var saving = image.SaveCommand.ExecuteAsync(null);
        image.ThemeIndex = (int)SpeedTestImageTheme.Light;
        await Until(() => image.HasError);
        pickers.SaveChoice.SetResult(canSave ? Path.Combine(folder, "speed.png") : Path.Combine(folder, "missing", "speed.png"));
        await saving;

        Assert.Equal("FUTO Backups could not make the image. Try again.", image.Error);
        Assert.False(image.IsDrawing);
        Assert.False(image.IsSaved);
    }

    [Fact]
    public async Task OnlyANewResultIsAnnounced()
    {
        var world = World(SpeedTestSamples.Result());
        var model = await world.SignedInAsync();
        using var speed = await ShownAsync(model);
        List<string> announced = [];
        speed.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(SpeedTestViewModel.Announcement) && speed.Announcement.Length > 0) announced.Add(speed.Announcement);
        };
        await speed.RefreshAsync();
        Assert.Empty(announced);

        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.Network));
        speed.StartOrCancelCommand.Execute(null);
        await Until(() => !speed.IsActive);
        Assert.Empty(announced);

        world.Engine.TestSpeed = (_, _) => Task.FromResult(SpeedTestSamples.Result(createdAt: "2026-12-22T09:30:00Z"));
        speed.StartOrCancelCommand.Execute(null);
        await Until(() => !speed.IsActive);
        Assert.Equal([speed.Summary], announced);
    }

    [Fact]
    public async Task ARefusalStaysOnScreenWhenTheFeatureIsGone()
    {
        var world = World();
        var model = await world.SignedInAsync();
        using var speed = await ShownAsync(model);
        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.NotAllowed));
        world.Account.Me = () => Task.FromResult(new AuthInfo("user-1", "Sam", "sam@example.com", SpeedTestSamples.ConnectionId));

        speed.StartOrCancelCommand.Execute(null);
        await Until(() => speed.HasError);

        Assert.False(speed.IsOffered);
        Assert.True(speed.IsShown);
        Assert.Equal(SpeedTestText.Failure(SpeedTestFailure.NotAllowed), speed.Error);
    }

    [Fact]
    public async Task ABusyClipboardIsReportedAsAFailedCopy()
    {
        var world = World();
        world.Engine.DrawSpeedTest = _ => Task.FromResult<byte[]>([7]);
        var files = new FakeFiles { CopyError = new InvalidOperationException("The clipboard is in use.") };
        var image = new SpeedTestImageViewModel(await world.SignedInAsync(), SpeedTestSamples.Result(), new FakePickers(), files);
        await image.DrawAsync();

        await image.CopyCommand.ExecuteAsync(null);

        Assert.Equal("Could not copy. Try again", image.CopyLabel);
        Assert.Equal(["copy image 7"], files.Calls);
    }

    [Fact]
    public async Task AFailedSaveSaysNothingAboutTheOtherColours()
    {
        var folder = Directory.CreateTempSubdirectory("futo-image-").FullName;
        var pickers = new FakePickers { SaveChoice = new TaskCompletionSource<string?>() };
        var world = World();
        world.Engine.DrawSpeedTest = theme => Task.FromResult<byte[]>([(byte)theme]);
        var image = new SpeedTestImageViewModel(await world.SignedInAsync(), SpeedTestSamples.Result(), pickers, new FakeFiles());
        await image.DrawAsync();

        var saving = image.SaveCommand.ExecuteAsync(null);
        image.ThemeIndex = (int)SpeedTestImageTheme.Light;
        await Until(() => image.HasImage);
        pickers.SaveChoice.SetResult(Path.Combine(folder, "missing", "speed.png"));
        await saving;

        Assert.False(image.HasError);
        Assert.False(image.IsSaved);
    }

    [Fact]
    public async Task ThePictureIsSavedWhereTheUserChooses()
    {
        var folder = Directory.CreateTempSubdirectory("futo-image-").FullName;
        var path = Path.Combine(folder, "speed.png");
        await File.WriteAllTextAsync(path, "an older picture", TestContext.Current.CancellationToken);
        var pickers = new FakePickers();
        pickers.Results.Enqueue(null);
        pickers.Results.Enqueue(Path.Combine(path, "missing", "speed.png"));
        pickers.Results.Enqueue(path);
        var image = new SpeedTestImageViewModel(await World().SignedInAsync(), SpeedTestSamples.Result(), pickers, new FakeFiles());
        await image.DrawAsync();

        await image.SaveCommand.ExecuteAsync(null);
        Assert.False(image.IsSaved);
        await image.SaveCommand.ExecuteAsync(null);
        Assert.StartsWith("FUTO Backups could not save the image: ", image.Error, StringComparison.Ordinal);
        await image.SaveCommand.ExecuteAsync(null);

        Assert.Equal("Saved", image.SaveLabel);
        Assert.False(image.HasError);
        Assert.Equal(image.Image, await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken));
        Assert.Equal([path], Directory.GetFiles(folder));
        Assert.Equal("save FUTO Backups speed test .png", pickers.Requests[0]);
    }

    [Fact]
    public async Task ASaveThatCannotReplaceWhatIsThereLeavesNothingBehind()
    {
        var folder = Directory.CreateTempSubdirectory("futo-image-").FullName;
        var taken = Directory.CreateDirectory(Path.Combine(folder, "speed.png")).FullName;
        var pickers = new FakePickers();
        pickers.Results.Enqueue(taken);
        var image = new SpeedTestImageViewModel(await World().SignedInAsync(), SpeedTestSamples.Result(), pickers, new FakeFiles());
        await image.DrawAsync();

        await image.SaveCommand.ExecuteAsync(null);

        Assert.StartsWith("FUTO Backups could not save the image: ", image.Error, StringComparison.Ordinal);
        Assert.False(image.IsSaved);
        Assert.Equal([taken], Directory.GetFileSystemEntries(folder));
    }

    [Fact]
    public async Task APictureThatCannotBeDrawnShowsAnError()
    {
        var world = World();
        world.Engine.DrawSpeedTest = _ => Task.FromException<byte[]>(new PlainMessageException("no"));
        var image = new SpeedTestImageViewModel(await world.SignedInAsync(), SpeedTestSamples.Result(), new FakePickers(), new FakeFiles());

        await image.DrawAsync();

        Assert.Equal("FUTO Backups could not make the image. Try again.", image.Error);
        Assert.False(image.IsDrawing);
        Assert.False(image.ShowsPreview);
        Assert.False(image.SaveCommand.CanExecute(null));
    }

    private static async Task Until(Func<bool> condition)
    {
        for (var attempt = 0; attempt < 500 && !condition(); attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.True(condition());
    }
}
