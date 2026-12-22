using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Tests.SpeedTests;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Models;

public sealed class SpeedTestModelTests
{
    private const string Connection = SpeedTestSamples.ConnectionId;

    private static AuthInfo Account(bool testsSpeed = true) =>
        new("user-1", "Sam", "sam@example.com", Connection, new Dictionary<string, bool> { [AuthInfo.SpeedTest] = testsSpeed });

    private static AppWorld World(AutomaticSpeedTests? automatic = null, bool testsSpeed = true) =>
        new() { AutomaticSpeedTests = automatic, Account = { Me = () => Task.FromResult(Account(testsSpeed)) } };

    private static async Task<SpeedTestResult> Held(TaskCompletionSource started, CancellationToken cancellation)
    {
        started.TrySetResult();
        await Task.Delay(Timeout.Infinite, cancellation);
        throw new InvalidOperationException("The test was not cancelled.");
    }

    private static async Task Until(Func<bool> condition)
    {
        for (var attempt = 0; attempt < 500 && !condition(); attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.True(condition());
    }

    private static AutomaticSpeedTests Automatic(TimeProvider? clock = null, string? file = null) =>
        new(file ?? Path.Combine(Directory.CreateTempSubdirectory("futo-automatic-").FullName, AutomaticSpeedTests.FileName), () => new MemoryStream(), clock, new Soonest());

    [Fact]
    public async Task ATestShowsItsProgressAndKeepsItsResult()
    {
        var world = World();
        var model = await world.SignedInAsync();
        List<SpeedTestState> states = [];
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.SpeedTest)) states.Add(model.SpeedTest);
        };
        world.Engine.TestSpeed = (onEvent, _) =>
        {
            onEvent(new SpeedTestEvent.Started());
            onEvent(new SpeedTestEvent.Waiting(SpeedTestDirection.Upload, 2, 30));
            onEvent(new SpeedTestEvent.Running(SpeedTestDirection.Upload, 8, 94_000_000, 5000, 20_000));
            onEvent(new SpeedTestEvent.Measured(SpeedTestDirection.Upload, new SpeedTestStage(8, 94_000_000), 10_000_000_000));
            return Task.FromResult(SpeedTestSamples.Result());
        };

        model.StartSpeedTest();
        await Until(() => !model.SpeedTest.IsActive);

        Assert.Equal(
            [
                new SpeedTestState.Starting(),
                new SpeedTestState.Waiting(SpeedTestDirection.Upload, 2, 30),
                new SpeedTestState.Running(SpeedTestDirection.Upload, 8, 94_000_000, 0.25),
                SpeedTestState.None,
            ],
            states);
        Assert.Equal(SpeedTestSamples.Result().Json, model.LastSpeedTest?.Json);
        Assert.Null(model.SpeedTestUpload);
        Assert.Equal(0, world.Platform.AwakeHolds);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public async Task OnlyAnAccountWithTheFeatureCanTest(bool testsSpeed, bool offered)
    {
        var world = World(testsSpeed: testsSpeed);
        var model = await world.SignedInAsync();

        model.StartSpeedTest();

        Assert.Equal(offered, model.OffersSpeedTest);
        await Until(() => !model.SpeedTest.IsActive);
        Assert.Equal(offered ? 1 : 0, world.Engine.SpeedTests.Count);
    }

    [Fact]
    public async Task AskingForATestLooksUpTheFeatureAgainWhenItWasMissing()
    {
        var world = World(testsSpeed: false);
        var model = await world.SignedInAsync();
        world.Engine.TestSpeed = (_, _) => Task.FromResult(SpeedTestSamples.Result());

        var refused = await Assert.ThrowsAsync<SpeedTestException>(() => model.TestSpeedAsync(SpeedTestTrigger.Manual, _ => { }, TestContext.Current.CancellationToken));
        world.Account.Me = () => Task.FromResult(Account());
        await model.TestSpeedAsync(SpeedTestTrigger.Manual, _ => { }, TestContext.Current.CancellationToken);

        Assert.Equal(SpeedTestFailure.NotAllowed, refused.Failure);
        Assert.Single(world.Engine.SpeedTests);
    }

    [Fact]
    public async Task WithoutTheHelpersNothingIsOffered()
    {
        var model = World().Model(missingHelper: "restic-proxy is missing");
        await model.StartAsync(TestContext.Current.CancellationToken);

        Assert.False(model.OffersSpeedTest);
    }

    [Fact]
    public async Task ABackupRefusesATestAndSaysWhy()
    {
        var world = World();
        var model = await world.SignedInAsync();
        var release = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => release.Task;

        model.BackUpNow();
        await Until(() => model.SpeedTestRefusal is not null);
        model.StartSpeedTest();

        Assert.False(model.CanStartSpeedTest);
        Assert.Empty(world.Engine.SpeedTests);
        release.SetResult(new RunRecord { Status = BackupStatus.Complete });
        await Until(() => model.CanStartSpeedTest);
        Assert.Null(model.SpeedTestRefusal);
    }

    [Fact]
    public async Task AFailedTestShowsItsReason()
    {
        var world = World();
        var model = await world.SignedInAsync();
        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.BackupStarted));

        model.StartSpeedTest();
        await Until(() => !model.SpeedTest.IsActive);

        Assert.Equal(new SpeedTestState.Failed("The test stopped because a backup started. Try again when the backup finishes.", MadeWay: true), model.SpeedTest);
        Assert.True(model.CanStartSpeedTest);
    }

    [Fact]
    public async Task AFailedDownloadShowsTheUploadTheServiceSaved()
    {
        var world = World();
        var model = await world.SignedInAsync();
        world.Account.SpeedTests = () => Task.FromResult<IReadOnlyList<SpeedTestResult>>([SpeedTestSamples.Result(download: "null")]);
        world.Engine.TestSpeed = (onEvent, _) =>
        {
            onEvent(new SpeedTestEvent.Measured(SpeedTestDirection.Upload, new SpeedTestStage(8, 94_000_000), 10_000_000_000));
            return Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.Network));
        };

        model.StartSpeedTest();
        await Until(() => model.LastSpeedTest is not null);

        Assert.IsType<SpeedTestState.Failed>(model.SpeedTest);
        Assert.Null(model.LastSpeedTest?.Download);
    }

    [Fact]
    public async Task CancellingShowsItAndEndsWithoutAnError()
    {
        var world = World();
        var model = await world.SignedInAsync();
        var started = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        world.Engine.TestSpeed = async (_, cancellation) =>
        {
            try
            {
                return await Held(started, cancellation);
            }
            finally
            {
                await release.Task;
            }
        };
        model.StartSpeedTest();
        await started.Task;

        model.CancelSpeedTest();

        Assert.Equal(new SpeedTestState.Cancelling(), model.SpeedTest);
        release.SetResult();
        await Until(() => !model.SpeedTest.IsActive);
        Assert.Equal(SpeedTestState.None, model.SpeedTest);
    }

    [Fact]
    public async Task SigningOutStopsTheTestAndForgetsTheResult()
    {
        var world = World();
        var model = await world.SignedInAsync();
        world.Account.SpeedTests = () => Task.FromResult<IReadOnlyList<SpeedTestResult>>([SpeedTestSamples.Result()]);
        await model.ListSpeedTestsAsync();
        Assert.NotNull(model.LastSpeedTest);
        var started = new TaskCompletionSource();
        var stopped = new TaskCompletionSource();
        world.Engine.TestSpeed = (_, cancellation) =>
        {
            cancellation.Register(stopped.SetResult);
            return Held(started, cancellation);
        };
        model.StartSpeedTest();
        await started.Task;

        model.Logout();

        await stopped.Task;
        Assert.Equal(SpeedTestState.None, model.SpeedTest);
        Assert.Null(model.LastSpeedTest);
        Assert.False(model.OffersSpeedTest);
    }

    [Fact]
    public async Task QuittingWaitsUntilTheTestHasLeft()
    {
        var world = World();
        var model = await world.SignedInAsync();
        var started = new TaskCompletionSource();
        var left = false;
        world.Engine.TestSpeed = async (_, cancellation) =>
        {
            try
            {
                return await Held(started, cancellation);
            }
            finally
            {
                await Task.Delay(50, CancellationToken.None);
                left = true;
            }
        };
        model.StartSpeedTest();
        await started.Task;

        await model.ShutDownAsync(false);

        Assert.True(left);
        Assert.False(model.CanStartSpeedTest);
    }

    [Fact]
    public async Task QuittingWhileTheFeatureIsLookedUpStartsNoTest()
    {
        var world = World(testsSpeed: false);
        var model = await world.SignedInAsync();
        var asked = new TaskCompletionSource();
        var answer = new TaskCompletionSource<AuthInfo>();
        world.Account.Me = () =>
        {
            asked.TrySetResult();
            return answer.Task;
        };
        var testing = model.TestSpeedAsync(SpeedTestTrigger.Manual, _ => { }, TestContext.Current.CancellationToken);
        await asked.Task;

        var quitting = model.ShutDownAsync(false);
        await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.False(quitting.IsCompleted);
        answer.SetResult(Account());

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => testing);
        await quitting;
        Assert.Empty(world.Engine.SpeedTests);
    }

    [Fact]
    public async Task ATimeoutIsShownAsAFailure()
    {
        var world = World();
        var model = await world.SignedInAsync();
        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new TaskCanceledException("The request timed out.", new TimeoutException()));

        model.StartSpeedTest();
        await Until(() => !model.SpeedTest.IsActive);

        Assert.IsType<SpeedTestState.Failed>(model.SpeedTest);
    }

    [Fact]
    public async Task TheLastResultIsTheNewestOneOfThisConnection()
    {
        var world = World();
        var model = await world.SignedInAsync();
        world.Account.SpeedTests = () => Task.FromResult<IReadOnlyList<SpeedTestResult>>(
        [
            SpeedTestSamples.Result(connectionId: "11111111-1111-1111-1111-111111111111", createdAt: "2026-12-22T09:30:00Z"),
            SpeedTestSamples.Result(connectionId: null, createdAt: "2026-12-21T09:30:00Z"),
            SpeedTestSamples.Result(createdAt: "2026-12-20T09:30:00Z"),
            SpeedTestSamples.Result(createdAt: "2026-12-19T09:30:00Z"),
        ]);

        await model.ListSpeedTestsAsync();

        Assert.Equal(new DateTimeOffset(2026, 12, 20, 9, 30, 0, TimeSpan.Zero), model.LastSpeedTest?.CreatedAt);
    }

    [Fact]
    public async Task AListReadBeforeTheDownloadFinishedDoesNotHideIt()
    {
        var world = World();
        var model = await world.SignedInAsync();
        var listed = new TaskCompletionSource<IReadOnlyList<SpeedTestResult>>();
        world.Account.SpeedTests = () => listed.Task;
        world.Engine.TestSpeed = (_, _) => Task.FromResult(SpeedTestSamples.Result());
        var listing = model.ListSpeedTestsAsync();
        model.StartSpeedTest();
        await Until(() => model.LastSpeedTest is not null && !model.SpeedTest.IsActive);

        listed.SetResult([SpeedTestSamples.Result(download: "null")]);
        await listing;

        Assert.NotNull(model.LastSpeedTest?.Download);
    }

    [Fact]
    public async Task TheAutomaticTestRunsOnceWithoutShowingAnything()
    {
        var world = World(Automatic());
        world.Engine.TestSpeed = (_, _) => Task.FromResult(SpeedTestSamples.Result("automatic"));
        var model = await world.SignedInAsync();

        model.Tick();
        await Until(() => model.LastSpeedTest is not null);
        model.Tick();
        model.Tick();

        Assert.Equal(SpeedTestState.None, model.SpeedTest);
        Assert.Equal([SpeedTestTrigger.Automatic], world.Engine.SpeedTests.Select(test => test.Trigger));
    }

    [Fact]
    public async Task AResetForgetsThatTheAutomaticTestIsDone()
    {
        var file = Path.Combine(Directory.CreateTempSubdirectory("futo-automatic-").FullName, AutomaticSpeedTests.FileName);
        var automatic = Automatic(file: file);
        var model = await World(automatic).SignedInAsync();
        automatic.Finish();
        File.Delete(file);

        Assert.True(await model.ResetThisPcAsync());

        Assert.True(automatic.IsDue(DateTimeOffset.Now));
    }

    [Theory]
    [InlineData(SpeedTestTrigger.Manual)]
    [InlineData(SpeedTestTrigger.Automatic)]
    public async Task ARefusedTestNoticesThatTheSessionEnded(SpeedTestTrigger trigger)
    {
        var world = World();
        var model = await world.SignedInAsync();
        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.NotAllowed));
        world.Account.Me = () => Task.FromException<AuthInfo>(new YuccaApiException("Unauthorized", 401, null, new Dictionary<string, IEnumerable<string>>(), null));

        await Assert.ThrowsAsync<SpeedTestException>(() => model.TestSpeedAsync(trigger, _ => { }, TestContext.Current.CancellationToken));

        Assert.True(model.SessionExpired);
        Assert.False(model.HasSession);
    }

    [Fact]
    public async Task AnAccountThatNeedsNoTestIsNotAskedAgain()
    {
        var clock = new LaterClock();
        var automatic = Automatic(clock);
        var world = World(automatic);
        world.Engine.TestSpeed = (_, _) => Task.FromException<SpeedTestResult>(new SpeedTestException(SpeedTestFailure.NotNeeded));
        var model = await world.SignedInAsync();
        model.Tick();
        await Until(() => world.Engine.SpeedTests.Count == 1);

        clock.Later = AutomaticSpeedTests.RetryDelay;
        await Until(() => !automatic.IsDue(DateTimeOffset.Now.AddYears(-1)));
        model.Tick();
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Single(world.Engine.SpeedTests);
        Assert.Equal(SpeedTestState.None, model.SpeedTest);
        Assert.Null(model.LastError);
    }

    [Fact]
    public async Task AFeatureThatIsSwitchedOnLaterIsNoticedWithoutConsentToTelemetry()
    {
        var world = World(Automatic(), testsSpeed: false);
        var model = await world.SignedInAsync();
        model.UpdateConfig(config => config with { TelemetryConsentedAt = null });
        world.Account.Me = () => Task.FromResult(Account());
        model.Tick();
        Assert.False(model.OffersSpeedTest);

        model.FeaturesRequestedAt = DateTimeOffset.Now - AppModel.FeatureRefreshInterval;
        model.Tick();
        await Until(() => model.CanStartSpeedTest);
        model.Tick();
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Empty(world.Engine.SpeedTests);
    }

    [Theory]
    [InlineData("metered")]
    [InlineData("limit")]
    [InlineData("no consent")]
    [InlineData("no feature")]
    [InlineData("no automatic tests")]
    public async Task TheAutomaticTestIsHeldBack(string reason)
    {
        var world = World(reason == "no automatic tests" ? null : Automatic(), testsSpeed: reason != "no feature");
        if (reason == "metered") world.Platform.MachineNow = world.Platform.MachineNow with { OnMeteredConnection = true };
        var model = await world.SignedInAsync();
        if (reason == "limit") await model.SetThrottleAsync(throttle => throttle with { BytesPerSec = 500_000 });
        if (reason == "no consent") model.UpdateConfig(config => config with { TelemetryConsentedAt = null });

        model.Tick();
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Empty(world.Engine.SpeedTests);
    }

    [Theory]
    [InlineData("metered", SpeedTestTrigger.Automatic, true)]
    [InlineData("limit", SpeedTestTrigger.Automatic, true)]
    [InlineData("no consent", SpeedTestTrigger.Automatic, true)]
    [InlineData("on battery", SpeedTestTrigger.Automatic, false)]
    [InlineData("metered", SpeedTestTrigger.Manual, false)]
    [InlineData("limit", SpeedTestTrigger.Manual, false)]
    public async Task OnlyAnAutomaticTestStopsWhenItIsNoLongerAllowed(string change, SpeedTestTrigger trigger, bool stops)
    {
        var automatic = Automatic();
        var world = World(trigger == SpeedTestTrigger.Automatic ? automatic : null);
        var started = new TaskCompletionSource();
        var stopped = false;
        world.Engine.TestSpeed = (_, cancellation) =>
        {
            cancellation.Register(() => stopped = true);
            return Held(started, cancellation);
        };
        var model = await world.SignedInAsync();
        if (trigger == SpeedTestTrigger.Automatic) model.Tick();
        else model.StartSpeedTest();
        await started.Task;

        if (change == "metered") world.Platform.ChangeMachine(world.Platform.MachineNow with { OnMeteredConnection = true });
        if (change == "on battery") world.Platform.ChangeMachine(world.Platform.MachineNow with { OnPower = false });
        if (change == "limit") await model.SetThrottleAsync(throttle => throttle with { BytesPerSec = 500_000 });
        if (change == "no consent") model.UpdateConfig(config => config with { TelemetryConsentedAt = null });

        Assert.Equal(stops, stopped);
        Assert.Equal(trigger, Assert.Single(world.Engine.SpeedTests).Trigger);
        Assert.Equal(trigger == SpeedTestTrigger.Manual, model.SpeedTest.IsActive);
        await model.ShutDownAsync(false);
    }

    [Fact]
    public async Task AnAutomaticTestThatWasStoppedIsTriedAgainLater()
    {
        var clock = new LaterClock();
        var automatic = Automatic(clock);
        var world = World(automatic);
        var started = new TaskCompletionSource();
        world.Engine.TestSpeed = (_, cancellation) => Held(started, cancellation);
        var model = await world.SignedInAsync();
        model.Tick();
        await started.Task;
        world.Platform.ChangeMachine(world.Platform.MachineNow with { OnMeteredConnection = true });
        world.Engine.TestSpeed = (_, _) => Task.FromResult(SpeedTestSamples.Result("automatic"));
        world.Platform.ChangeMachine(world.Platform.MachineNow with { OnMeteredConnection = false });
        await Task.Delay(100, TestContext.Current.CancellationToken);
        Assert.Single(world.Engine.SpeedTests);

        clock.Later = AutomaticSpeedTests.RetryDelay;
        await Until(() =>
        {
            model.Tick();
            return model.LastSpeedTest is not null;
        });

        Assert.Equal(2, world.Engine.SpeedTests.Count);
    }

    [Fact]
    public async Task TheAutomaticTestWaitsForABackup()
    {
        var world = World(Automatic());
        var model = await world.SignedInAsync();
        var release = new TaskCompletionSource<RunRecord>();
        world.Engine.Backup = _ => release.Task;
        model.BackUpNow();
        await Until(() => model.SpeedTestRefusal is not null);

        model.Tick();
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Empty(world.Engine.SpeedTests);
        release.SetResult(new RunRecord { Status = BackupStatus.Complete });
    }

    private sealed class LaterClock : TimeProvider
    {
        public TimeSpan Later { get; set; }

        public override DateTimeOffset GetUtcNow() => base.GetUtcNow() + Later;
    }

    private sealed class Soonest : Random
    {
        public override double NextDouble() => 0;
    }
}
