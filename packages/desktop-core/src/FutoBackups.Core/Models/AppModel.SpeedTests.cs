using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;

namespace FutoBackups.Core.Models;

public sealed partial class AppModel
{
    public static readonly TimeSpan FeatureRefreshInterval = TimeSpan.FromHours(6);

    private readonly AutomaticSpeedTests? automaticSpeedTests;
    private CancellationTokenSource speedTestStop = new();
    private Task speedTestsSettled = Task.CompletedTask;
    private CancellationTokenSource? automaticSpeedTestStop;

    [ObservableProperty] public partial SpeedTestState SpeedTest { get; private set; } = SpeedTestState.None;

    [ObservableProperty] public partial SpeedTestMeasurement? SpeedTestUpload { get; private set; }

    [ObservableProperty] public partial SpeedTestResult? LastSpeedTest { get; private set; }

    internal DateTimeOffset? FeaturesRequestedAt { get; set; }

    public bool OffersSpeedTest => engine is not null && HasSession && Account?.TestsSpeed == true;

    public string? SpeedTestRefusal => OperationRunning ? BusyText : null;

    public bool CanStartSpeedTest => OffersSpeedTest && SpeedTestRefusal is null && !SpeedTest.IsActive && !shuttingDown;

    private bool AllowsAutomaticSpeedTest => Config.TelemetryConsentedAt is not null && AutomaticSpeedTests.Allows(Config, Machine);

    partial void OnConfigChanged(AppConfig value) => StopAutomaticSpeedTestWhenHeldBack();

    partial void OnMachineChanged(MachineState value) => StopAutomaticSpeedTestWhenHeldBack();

    public void StartSpeedTest()
    {
        if (!CanStartSpeedTest) return;
        SpeedTestUpload = null;
        SpeedTest = new SpeedTestState.Starting();
        _ = ShowSpeedTestAsync(speedTestStop.Token);
    }

    public void CancelSpeedTest()
    {
        if (!SpeedTest.IsActive) return;
        SpeedTest = new SpeedTestState.Cancelling();
        StopSpeedTests();
    }

    public async Task<SpeedTestResult> TestSpeedAsync(SpeedTestTrigger trigger, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default)
    {
        if (engine is null || shuttingDown) throw new SpeedTestException(SpeedTestFailure.Unavailable);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(speedTestStop.Token, cancellation);
        var testing = TestSpeedAsync(engine, trigger, onEvent, stop.Token);
        speedTestsSettled = Task.WhenAll(speedTestsSettled, SettledAsync(testing));
        return await testing;
    }

    private async Task<SpeedTestResult> TestSpeedAsync(IBackupEngine engine, SpeedTestTrigger trigger, Action<SpeedTestEvent> onEvent, CancellationToken stopping)
    {
        var token = sessionToken;
        if (!OffersSpeedTest) await RefreshFeaturesAsync(token, stopping);
        stopping.ThrowIfCancellationRequested();
        if (!OffersSpeedTest) throw new SpeedTestException(Account is null ? SpeedTestFailure.Network : SpeedTestFailure.NotAllowed);
        if (SpeedTestRefusal is { } refusal) throw new PlainMessageException(refusal);
        var snapshot = Config;
        try
        {
            return await Task.Run(() => engine.TestSpeedAsync(snapshot, trigger, onEvent, stopping), CancellationToken.None);
        }
        catch (SpeedTestException error) when (error.Failure == SpeedTestFailure.NotAllowed)
        {
            await RefreshFeaturesAsync(token, stopping);
            throw;
        }
    }

    public async Task<byte[]> DrawSpeedTestAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default) =>
        engine is null ? throw new PlainMessageException(missingHelperText ?? SetupIncomplete) : await engine.DrawSpeedTestAsync(result, theme, cancellation);

    public async Task RefreshSpeedTestsAsync()
    {
        await RefreshFeaturesAsync(sessionToken);
        await ListSpeedTestsAsync();
    }

    public Task ListSpeedTestsAsync() =>
        OffersSpeedTest && sessionToken is { } token ? ListSpeedTestsAsync(token) : Task.CompletedTask;

    private async Task ListSpeedTestsAsync(string token)
    {
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, token);
            var results = await client.ListSpeedTestsAsync();
            if (token != sessionToken) return;
            var newest = results.FirstOrDefault(result => result.ConnectionId is not null && result.ConnectionId == Account?.ConnectionId);
            if (newest is not null && !IsOutdated(newest))
            {
                LastSpeedTest = newest;
            }
        }
        catch (Exception error)
        {
            if (token == sessionToken) Message(error, token);
        }
    }

    private bool IsOutdated(SpeedTestResult listed) =>
        LastSpeedTest is { } last && (last.CreatedAt > listed.CreatedAt || (last.Id == listed.Id && last.Download is not null && listed.Download is null));

    private async Task ShowSpeedTestAsync(CancellationToken stopped)
    {
        var token = sessionToken;
        var ended = SpeedTestState.None;
        var finished = false;
        try
        {
            using (Config.KeepsAwake ? platform.KeepAwake() : null)
            {
                var result = await TestSpeedAsync(SpeedTestTrigger.Manual, happened => platform.Post(() => Show(happened, stopped)), stopped);
                finished = true;
                if (token == sessionToken) LastSpeedTest = result;
            }
        }
        catch (OperationCanceledException error) when (ErrorMessage.IsCancellation(error))
        {
        }
        catch (Exception error)
        {
            ended = new SpeedTestState.Failed(Message(error, token) ?? error.Message, error is SpeedTestException { Failure: SpeedTestFailure.BackupStarted or SpeedTestFailure.RestoreStarted });
        }

        if (token != sessionToken) return;
        var savedOnlyTheUpload = !finished && SpeedTestUpload is not null;
        SpeedTest = ended;
        SpeedTestUpload = null;
        if (savedOnlyTheUpload && token is not null) await ListSpeedTestsAsync(token);
    }

    private void Show(SpeedTestEvent happened, CancellationToken stopped)
    {
        if (stopped.IsCancellationRequested || !SpeedTest.IsActive) return;
        switch (happened)
        {
            case SpeedTestEvent.Waiting waiting:
                SpeedTest = new SpeedTestState.Waiting(waiting.Direction, waiting.Position, waiting.EstimatedWaitSeconds);
                break;
            case SpeedTestEvent.Running running:
                SpeedTest = new SpeedTestState.Running(running.Direction, running.Connections, running.BitsPerSecond, running.TotalMs > 0 ? Math.Clamp((double)running.ElapsedMs / running.TotalMs, 0, 1) : 0);
                break;
            case SpeedTestEvent.Measured { Direction: SpeedTestDirection.Upload } measured:
                SpeedTestUpload = new SpeedTestMeasurement(measured.MaxBitsPerSecond, [.. SpeedTestUpload?.Stages ?? [], measured.Stage]);
                break;
        }
    }

    private void StopSpeedTests()
    {
        var stopping = speedTestStop;
        speedTestStop = new CancellationTokenSource();
        stopping.Cancel();
    }

    private void ForgetSpeedTests()
    {
        StopSpeedTests();
        SpeedTest = SpeedTestState.None;
        SpeedTestUpload = null;
        LastSpeedTest = null;
        FeaturesRequestedAt = null;
    }

    private void TestSpeedWhenDue()
    {
        if (engine is null || !HasSession || shuttingDown) return;
        if (!OffersSpeedTest)
        {
            RefreshFeaturesWhenDue();
            return;
        }

        if (automaticSpeedTests is not { } automatic || Config.TelemetryConsentedAt is not { } consentedAt || engine.IsRunning
            || OperationRunning || SpeedTest.IsActive || automaticSpeedTestStop is not null)
        {
            return;
        }

        if (!automatic.IsDue(consentedAt) || !AllowsAutomaticSpeedTest) return;
        _ = TestSpeedAutomaticallyAsync(automatic);
    }

    private async Task TestSpeedAutomaticallyAsync(AutomaticSpeedTests automatic)
    {
        using var stop = new CancellationTokenSource();
        automaticSpeedTestStop = stop;
        var token = sessionToken;
        try
        {
            using var claim = automatic.TryBegin();
            if (claim is null) return;
            var result = await TestSpeedAsync(SpeedTestTrigger.Automatic, _ => { }, stop.Token);
            automatic.Finish();
            if (token == sessionToken) LastSpeedTest = result;
        }
        catch (SpeedTestException error) when (error.Failure == SpeedTestFailure.NotNeeded)
        {
            automatic.Finish();
        }
        catch (Exception)
        {
        }
        finally
        {
            automaticSpeedTestStop = null;
        }
    }

    private void StopAutomaticSpeedTestWhenHeldBack()
    {
        if (automaticSpeedTestStop is { } running && !AllowsAutomaticSpeedTest) running.Cancel();
    }

    private void RefreshFeaturesWhenDue()
    {
        FeaturesRequestedAt ??= DateTimeOffset.Now;
        if (DateTimeOffset.Now - FeaturesRequestedAt < FeatureRefreshInterval) return;
        _ = RefreshFeaturesAsync(sessionToken);
    }

    private async Task RefreshFeaturesAsync(string? token, CancellationToken cancellation = default)
    {
        FeaturesRequestedAt = DateTimeOffset.Now;
        if (token is null) return;
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, token, cancellation);
            var info = await client.MeAsync(cancellation);
            if (token == sessionToken) Account = info;
        }
        catch (Exception error)
        {
            if (token == sessionToken) Message(error, token);
        }
    }

    private static async Task SettledAsync(Task testing) => await testing.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
}
