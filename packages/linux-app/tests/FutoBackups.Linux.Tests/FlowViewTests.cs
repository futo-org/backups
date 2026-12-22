using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

using static FutoBackups.Linux.Pages.Flow.FlowView;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class FlowViewTests : IAsyncDisposable
{
    private static readonly RemoteRepository ThisComputer = new("this", "this-computer", false, null, "linux");
    private static readonly RemoteRepository Laptop = new("laptop", "laptop", false, null, "linux");

    private static readonly LoginState[] Logins =
    [
        new LoginState.Idle(),
        new LoginState.Waiting("ABCD-EFGH", new Uri("https://futo.cloud/device")),
        new LoginState.Finishing(),
        new LoginState.Failed("Could not connect"),
    ];

    private static readonly (RecoveryKeyStep? Step, string[] Chain)[] KeyChains =
    [
        (null, [Save]),
        (new RecoveryKeyStep.Save(), [Save]),
        (new RecoveryKeyStep.Confirm(), [Save, Confirm]),
        (new RecoveryKeyStep.ChooseRepository([ThisComputer, Laptop]), [Save, Choose]),
        (new RecoveryKeyStep.RepositoryKey(Laptop, [ThisComputer, Laptop], false), [Save, Choose, Entry]),
        (new RecoveryKeyStep.RepositoryKey(ThisComputer, [ThisComputer], true), [Save, Choose, Entry]),
        (new RecoveryKeyStep.NewBackupKey([ThisComputer, Laptop]), [Save, Choose, Entry]),
        (new RecoveryKeyStep.NewBackupKey([]), [Save, Entry]),
        (new RecoveryKeyStep.ImportKey(), [Entry]),
    ];

    private readonly string directory = Directory.CreateTempSubdirectory("futo-flow-view-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");

    public FlowViewTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    public static TheoryData<AppStage> Stages => [.. Enum.GetValues<AppStage>()];

    [Theory]
    [MemberData(nameof(Stages))]
    public void TheNavigationStackFollowsTheStageAndKeyStepInEveryLoginState(AppStage stage)
    {
        foreach (var (step, keyChain) in KeyChains)
        {
            foreach (var login in Logins)
            {
                foreach (var onboarding in new[] { 0, 1 })
                {
                    string[]? expected = stage switch
                    {
                        AppStage.Launching => [Launching],
                        AppStage.TelemetryConsent => [FlowView.Telemetry],
                        AppStage.Welcome => [Welcome],
                        AppStage.RecoveryKey => keyChain,
                        AppStage.Onboarding => onboarding == 1 ? [Folders, Ready] : [Folders],
                        _ => null,
                    };

                    var chain = Chain(new FlowPosition(stage, step, login, onboarding, ShowsEntryBack: true));

                    Assert.Equal(expected, chain);
                }
            }
        }
    }

    [Fact]
    public void OnlyPagesWithAWindowsBackLinkCanBePoppedAndNotWhileAKeyIsChecked()
    {
        foreach (var (step, chain) in KeyChains)
        {
            foreach (var (showsEntryBack, checkingKey, verifying) in new[] { (true, false, false), (false, false, false), (true, true, false), (true, false, true) })
            {
                var position = new FlowPosition(AppStage.RecoveryKey, step, new LoginState.Idle(), 0, showsEntryBack, checkingKey, verifying);

                Assert.True(CanPop(Confirm, position, chain));
                Assert.Equal(!verifying, CanPop(Choose, position, chain));
                Assert.True(CanPop(Ready, position, chain));
                Assert.Equal(showsEntryBack && !checkingKey && chain.Length > 1, CanPop(Entry, position, chain));
                foreach (var root in new[] { Launching, FlowView.Telemetry, Welcome, Save, Folders })
                {
                    Assert.False(CanPop(root, position, chain));
                }
            }
        }
    }

    [Fact]
    public async Task GoingBackFromAPageRunsTheCommandOfItsWindowsBackLink()
    {
        using var flow = await StartedFlowAsync();

        Assert.Same(flow.ViewKeyAgainCommand, BackCommand(Confirm, flow));
        Assert.Same(flow.ChooseBackCommand, BackCommand(Choose, flow));
        Assert.Same(flow.EntryBackCommand, BackCommand(Entry, flow));
        Assert.Same(flow.ReadyBackCommand, BackCommand(Ready, flow));
        Assert.All(new[] { Launching, FlowView.Telemetry, Welcome, Save, Folders }, root => Assert.Null(BackCommand(root, flow)));
    }

    [Fact]
    public async Task EachBackCommandLeavesTheStackOnePageShorter()
    {
        using var flow = await StartedFlowAsync();
        var among = new[] { ThisComputer, Laptop };
        RecoveryKeyStep[] steps =
        [
            new RecoveryKeyStep.Confirm(),
            new RecoveryKeyStep.ChooseRepository(among),
            new RecoveryKeyStep.RepositoryKey(Laptop, among, false),
            new RecoveryKeyStep.NewBackupKey(among),
            new RecoveryKeyStep.NewBackupKey([]),
        ];

        foreach (var step in steps)
        {
            flow.Model.ShowRecoveryKeyStep(step);
            var before = Chain(FlowPosition.Of(flow))!;

            BackCommand(before[^1], flow)!.Execute(null);

            Assert.Equal(before.Take(before.Count - 1), Chain(FlowPosition.Of(flow)));
        }
    }

    [Fact]
    public async Task TheReadyPageStartsWithAutomaticUpdateChecksOff()
    {
        using var flow = await StartedFlowAsync();

        Assert.False(flow.CheckForUpdates);
        Assert.False(flow.UpdatesAvailable);
    }

    [Fact]
    public void TheWordmarkHasASharpImageForEveryScaleUpToThree()
    {
        var files = Resources.All();

        foreach (var dark in new[] { false, true })
        {
            foreach (var scale in new[] { 1, 2, 3 })
            {
                Assert.Contains(WelcomePage.WordmarkPath(dark, scale), files);
            }
        }
    }

    private async Task<FlowViewModel> StartedFlowAsync()
    {
        var platform = new StubPlatform(directory);
        var model = MockServices.Model(platform);
        models.Add(model);
        await model.StartAsync();
        model.GrantTelemetryConsent();
        var known = new LinuxKnownFolders(directory, UserDirectories.Parse(directory, string.Empty));
        var front = new FrontEnd();
        return new FlowViewModel(model, known, front, front, front, front, new LinuxUpdater(model), front);
    }

    private sealed class FrontEnd : IPickers, IDialogs, IClipboard, IBrowser, IAppShell
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<string?>(null);

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<IReadOnlyList<string>>([]);

        public Task<string?> PickFileAsync() => Task.FromResult<string?>(null);

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Task.FromResult<string?>(null);

        public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal) => Task.FromResult(false);

        public Task ShowWarningsAsync(BackupWarnings warnings) => Task.CompletedTask;

        public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => Task.CompletedTask;

        public Task ShowExclusionsAsync() => Task.CompletedTask;

        public Task ShowChangeRecoveryKeyAsync() => Task.CompletedTask;

        public Task ShowLicencesAsync() => Task.CompletedTask;

        public Task ShowUnlinkAsync() => Task.CompletedTask;

        public Task ShowDeleteBackupAsync() => Task.CompletedTask;

        public Task ShowSpeedTestImageAsync(SpeedTestResult result) => Task.CompletedTask;

        public Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot) => Task.FromResult<IReadOnlyList<SnapshotEntry>?>(null);

        public bool Copy(string text) => true;

        public bool CopySecret(string text) => true;

        public Task<bool> CopyImageAsync(byte[] png) => Task.FromResult(true);

        public void Open(Uri url)
        {
        }

        public void ShowFolders()
        {
        }

        public void Quit()
        {
        }
    }
}

internal sealed class StubPlatform(string home) : IPlatform
{
    public DesktopPlatform Desktop => DesktopPlatform.Linux;

    public string ComputerName => "this-computer";

    public string Home => home;

    public string AppVersion => "0.0.0";

    public bool AllowsServerSelection => false;

    public bool LaunchAtLogin { get; set; }

    public event Action? MachineChanged
    {
        add { }
        remove { }
    }

    public void Post(Action action) => action();

    public Task<bool> OpenAsync(Uri url) => Task.FromResult(true);

    public void ShowFailureNotification(FailureNotice notice)
    {
    }

    public void WithdrawFailureNotifications()
    {
    }

    public Task<OwnerCheck> ConfirmOwnerAsync(string message) => Task.FromResult(OwnerCheck.Confirmed);

    public MachineState Machine() => new(true, true, OnMeteredConnection: false, false, []);

    public IDisposable KeepAwake() => new MemoryStream();
}
