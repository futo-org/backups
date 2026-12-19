using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class QuitTests
{
    [Fact]
    public async Task ASignalSavesThePendingUploadLimitBeforeClosingPersistence()
    {
        var previous = Environment.GetEnvironmentVariable("TMPDIR");
        var directory = Directory.CreateTempSubdirectory("futo-quit-").FullName;
        Environment.SetEnvironmentVariable("TMPDIR", directory);
        try
        {
            var platform = new StubPlatform(directory);
            var model = MockServices.Model(platform);
            var store = new ConfigStore(Path.Combine(MockServices.Folder, "config.json"));
            var dialogs = new LinuxDialogs(new WindowHost());
            using var settings = new SettingsViewModel(model, new LinuxUpdater(model), dialogs, new NoBrowser());
            var drafts = SettingsDrafts.For(settings);
            settings.Limit.Draft = "700";

            model.BeginShutDown(interrupted: true);
            await LinuxApp.ShutDownAfterSavingAsync(drafts.LeaveAsync(), drafts.Unsaved,
                () => model.ShutDownAsync(interrupted: true), LinuxApp.DraftSaveLimit);

            Assert.Empty(drafts.Unsaved());
            Assert.Equal(UploadLimit.BytesPerSecond("700"), store.Load(platform.ComputerName, platform.Home, platform.Desktop).Throttle.BytesPerSec);
        }
        finally
        {
            Environment.SetEnvironmentVariable("TMPDIR", previous);
            Directory.Delete(directory, true);
        }
    }

    [Theory]
    [InlineData(true, false, false, true, QuitPrompt.WhileRunning)]
    [InlineData(true, false, true, false, QuitPrompt.WhileRunning)]
    [InlineData(false, true, false, true, QuitPrompt.WhileChangingKey)]
    [InlineData(false, false, false, true, QuitPrompt.StopsSchedule)]
    [InlineData(false, false, false, false, QuitPrompt.None)]
    [InlineData(false, false, true, true, QuitPrompt.None)]
    [InlineData(false, false, true, false, QuitPrompt.None)]
    public void QuittingAsksFirstWhenItStopsWorkOrScheduledBackups(bool running, bool changingKey, bool showsFlowPage, bool scheduled, QuitPrompt expected) =>
        Assert.Equal(expected, LinuxApp.QuitPromptFor(running, changingKey, showsFlowPage, scheduled));

    [Theory]
    [InlineData(Alerts.Quit, true)]
    [InlineData(Alerts.Cancel, false)]
    public async Task QuittingSaysScheduledBackupsStopAndCancelsByDefault(string answer, bool quits)
    {
        var shown = new List<(string Heading, string Body, IReadOnlyList<AlertResponse> Responses, string Default, string Close)>();
        var dialogs = new LinuxDialogs(new WindowHost(), (heading, body, responses, defaultResponse, closeResponse) =>
        {
            shown.Add((heading, body, responses, defaultResponse, closeResponse));
            return Task.FromResult(answer);
        });

        Assert.Equal(quits, await Alerts.QuitAsync(dialogs));

        var alert = Assert.Single(shown);
        Assert.Equal((Text.TrayQuit, Text.TrayQuitHelp, Alerts.Cancel, Alerts.Cancel), (alert.Heading, alert.Body, alert.Default, alert.Close));
        Assert.Equal(
            [new AlertResponse(Alerts.Cancel, Text.CommonCancel), new AlertResponse(Alerts.Quit, Text.FlowQuit, Adw.ResponseAppearance.Destructive)],
            alert.Responses);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task QuittingWhileRunningAlsoSaysScheduledBackupsStop(bool restoring)
    {
        string? body = null;
        var dialogs = new LinuxDialogs(new WindowHost(), (_, shownBody, _, _, closeResponse) =>
        {
            body = shownBody;
            return Task.FromResult(closeResponse);
        });

        Assert.False(await Alerts.QuitWhileRunningAsync(dialogs, restoring));

        Assert.Equal((restoring ? Text.OverviewCancelRestoreBody : Text.OverviewCancelBackupBody) + "\n\n" + Text.TrayQuitHelp, body);
    }
    private sealed class NoBrowser : IBrowser
    {
        public void Open(Uri url)
        {
        }
    }
}
