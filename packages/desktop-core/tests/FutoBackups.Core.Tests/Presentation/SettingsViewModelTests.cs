using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Core.Tests.Presentation;

public class SettingsViewModelTests
{
    private sealed record Setup(SettingsViewModel Settings, FakeUpdater Updater, FakeDialogs Dialogs, FakeFiles Browser);

    private static async Task<Setup> SettingsAsync()
    {
        var model = await new AppWorld().SignedInAsync();
        var updater = new FakeUpdater();
        var dialogs = new FakeDialogs();
        var browser = new FakeFiles();
        return new Setup(new SettingsViewModel(model, updater, dialogs, browser), updater, dialogs, browser);
    }

    [Fact]
    public async Task AnUpdateReadyToInstallIsNamedInTheVersionLine()
    {
        var setup = await SettingsAsync();

        setup.Updater.ReadyVersion = "1.40.0";

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.SettingsUpdateReady, "1.40.0"), setup.Settings.VersionText);
    }

    [Fact]
    public async Task CheckingIsUnavailableWhileTheUpdaterIsChecking()
    {
        var setup = await SettingsAsync();

        setup.Updater.IsChecking = true;
        await setup.Settings.CheckForUpdatesCommand.ExecuteAsync(null);

        Assert.False(setup.Settings.CanCheckForUpdates);
        Assert.Equal(1, setup.Updater.Checks);
    }

    [Fact]
    public async Task HelpSupportIssuesAndTheAccountOpenInTheBrowser()
    {
        var setup = await SettingsAsync();

        setup.Settings.OpenHelpCommand.Execute(null);
        setup.Settings.GetSupportCommand.Execute(null);
        setup.Settings.ReportIssueCommand.Execute(null);
        setup.Settings.OpenAccountCommand.Execute(null);

        Assert.Equal([$"browse {Links.Help}", $"browse {Links.Support}", $"browse {Links.Issues}", "browse https://futo.cloud/"], setup.Browser.Calls);
    }

    [Fact]
    public async Task EachDialogButtonOpensItsDialog()
    {
        var setup = await SettingsAsync();

        await setup.Settings.ViewLicencesCommand.ExecuteAsync(null);
        await setup.Settings.UnlinkCommand.ExecuteAsync(null);
        await setup.Settings.DeleteBackupCommand.ExecuteAsync(null);
        await setup.Settings.ChangeRecoveryKeyCommand.ExecuteAsync(null);

        Assert.Equal(["licences", "unlink", "delete-backup", "change-recovery-key"], setup.Dialogs.Shown);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AShorterRetentionIsAppliedOnlyOnceConfirmed(bool confirms)
    {
        var setup = await SettingsAsync();
        setup.Dialogs.Confirms = confirms;
        var before = setup.Settings.Model.Config.SnapshotRetention;

        setup.Settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);

        Assert.Equal(1, setup.Dialogs.Shown.Count(dialog => dialog.StartsWith("confirm", StringComparison.Ordinal)));
        Assert.Equal(confirms ? RetentionPreset.Days15.Retention() : before, setup.Settings.Model.Config.SnapshotRetention);
    }
}
