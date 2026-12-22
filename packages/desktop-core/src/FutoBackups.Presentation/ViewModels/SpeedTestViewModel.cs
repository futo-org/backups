using System.Globalization;

using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class SpeedTestViewModel : ModelViewModel
{
    private readonly IDialogs dialogs;
    private bool wasActive;
    private SpeedTestResult? resultBeforeTest;

    public SpeedTestViewModel(AppModel model, IDialogs dialogs)
        : base(model)
    {
        this.dialogs = dialogs;
    }

    public bool IsOffered => Model.OffersSpeedTest;

    public bool IsShown => IsOffered || HasError;

    public bool IsActive => Model.SpeedTest.IsActive;

    public string ActionLabel => IsActive ? Text.CommonCancel : Text.SpeedTestStart;

    public string Status => Model.SpeedTest switch
    {
        SpeedTestState.Starting => Text.SpeedTestStarting,
        SpeedTestState.Waiting waiting => SpeedTestText.Waiting(waiting.Direction),
        SpeedTestState.Running running => SpeedTestText.Testing(running.Direction),
        SpeedTestState.Cancelling => Text.SpeedTestCancelling,
        _ => string.Empty,
    };

    public string Detail => Model.SpeedTest switch
    {
        SpeedTestState.Waiting waiting => SpeedTestText.Queue(waiting.Position, waiting.EstimatedWaitSeconds),
        SpeedTestState.Running running => SpeedTestText.Live(running.BitsPerSecond, running.Connections),
        _ => string.Empty,
    };

    public bool HasDetail => Detail.Length > 0;

    public bool IsMeasuring => Model.SpeedTest is SpeedTestState.Running;

    public bool IsPending => IsActive && !IsMeasuring;

    public double Progress => Model.SpeedTest is SpeedTestState.Running running ? running.Fraction : 0;

    public string Refusal => IsOffered && !IsActive && Model.SpeedTest is not SpeedTestState.Failed { MadeWay: true } ? Model.SpeedTestRefusal ?? string.Empty : string.Empty;

    public bool IsRefused => Refusal.Length > 0;

    public string Error => Model.SpeedTest is SpeedTestState.Failed failed ? failed.Message : string.Empty;

    public bool HasError => Error.Length > 0;

    public bool HasResult => IsOffered && Upload is { Stages.Count: > 0 };

    public string UploadSpeed => SpeedTestText.Headline(Upload) ?? Text.SpeedTestNotMeasured;

    public string DownloadSpeed => SpeedTestText.Headline(Download) ?? Unmeasured;

    public string Latency => FinishedResult is { } result ? SpeedTestText.Latency(result) ?? string.Empty : string.Empty;

    public bool HasLatency => Latency.Length > 0;

    public string LoadedLatency => FinishedResult is { } result ? SpeedTestText.LoadedLatency(result) ?? string.Empty : string.Empty;

    public bool HasLoadedLatency => LoadedLatency.Length > 0;

    public string Summary => FinishedResult is { } result ? SpeedTestText.Summary(result) : string.Empty;

    public string Announcement { get; private set; } = string.Empty;

    public IReadOnlyList<SpeedTestRow> Rows => SpeedTestRow.For(Upload, Download,
        Model.Config.UploadConnections ?? Model.AutomaticConnections ?? Model.LastSpeedTest?.Connections, Unmeasured);

    public string TestedText => FinishedResult is { } result ? string.Format(CultureInfo.CurrentCulture, Text.SpeedTestLastTested, Format.ShortAbsolute(result.CreatedAt)) : string.Empty;

    public bool HasTestedText => TestedText.Length > 0;

    public bool IsAutomaticResult => FinishedResult?.Trigger == SpeedTestTrigger.Automatic;

    public bool CanShare => FinishedResult?.CanShare == true;

    public Task RefreshAsync() => Model.RefreshSpeedTestsAsync();

    protected override void OnModelChanged()
    {
        StartOrCancelCommand.NotifyCanExecuteChanged();
        ShareCommand.NotifyCanExecuteChanged();
        AnnounceNewResult();
    }

    private void AnnounceNewResult()
    {
        if (IsActive == wasActive) return;
        wasActive = IsActive;
        if (IsActive) resultBeforeTest = Model.LastSpeedTest;
        Announcement = IsActive || ReferenceEquals(Model.LastSpeedTest, resultBeforeTest) ? string.Empty : Summary;
    }

    private bool CanStartOrCancel => Model.CanStartSpeedTest || Model.SpeedTest is { IsActive: true } and not SpeedTestState.Cancelling;

    private SpeedTestResult? FinishedResult => IsActive || !IsOffered ? null : Model.LastSpeedTest;

    private SpeedTestMeasurement? Upload => IsActive ? Model.SpeedTestUpload : FinishedResult?.Upload;

    private SpeedTestMeasurement? Download => FinishedResult?.Download;

    private string Unmeasured => IsActive ? string.Empty : Text.SpeedTestNotMeasured;

    [RelayCommand(CanExecute = nameof(CanStartOrCancel))]
    private void StartOrCancel()
    {
        if (IsActive)
        {
            Model.CancelSpeedTest();
        }
        else
        {
            Model.StartSpeedTest();
        }
    }

    [RelayCommand(CanExecute = nameof(CanShare))]
    private Task ShareAsync() => FinishedResult is { CanShare: true } result ? dialogs.ShowSpeedTestImageAsync(result) : Task.CompletedTask;
}
