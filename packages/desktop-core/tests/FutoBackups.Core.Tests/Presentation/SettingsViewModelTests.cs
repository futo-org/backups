using System.Globalization;

using FutoBackups.Core.Api;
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
        Assert.Equal([ConfirmKind.Destructive], setup.Dialogs.Kinds);
        Assert.Equal(confirms ? RetentionPreset.Days15.Retention() : before, setup.Settings.Model.Config.SnapshotRetention);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AWriteOnceBackupShowsNeverAndRefusesEveryRetentionChange(bool custom)
    {
        var setup = await SettingsAsync();
        var model = setup.Settings.Model;
        var stored = custom ? new SnapshotRetention(new RetentionPolicy { KeepWithinDaily = "7d" }) : RetentionPreset.Days30.Retention();
        model.SetRetention(stored);
        Assert.Null(await model.EnableWriteOnceAsync());
        using var settings = new SettingsViewModel(model, setup.Updater, setup.Dialogs, setup.Browser);

        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);
        settings.Retention.Fields[0].Draft = "1";
        await settings.Retention.ApplyCommand.ExecuteAsync(null);

        Assert.Equal(Array.IndexOf(RetentionPresets.All, RetentionPreset.Never), settings.RetentionIndex);
        Assert.False(settings.IsEditingCustomRetention);
        Assert.False(settings.CanChangeRetention);
        Assert.False(settings.Retention.IsSaved);
        Assert.Empty(setup.Dialogs.Shown);
        Assert.Equal(stored, model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task TurningOnWriteOnceMovesTheRetentionChoiceToNever()
    {
        var setup = await SettingsAsync();
        var raised = new List<string?>();
        setup.Settings.PropertyChanged += (_, args) => raised.Add(args.PropertyName);

        setup.Settings.IsWriteOnce = true;

        Assert.True(setup.Settings.Model.Config.IsWriteOnce);
        Assert.Contains(nameof(SettingsViewModel.RetentionIndex), raised);
        Assert.Equal(Array.IndexOf(RetentionPresets.All, RetentionPreset.Never), setup.Settings.RetentionIndex);
    }

    [Fact]
    public async Task TurningOnWriteOnceAsksAsADestructiveChoice()
    {
        var setup = await SettingsAsync();
        setup.Dialogs.Confirms = false;

        setup.Settings.IsWriteOnce = true;

        Assert.Equal([$"confirm {Text.SettingsWriteOnceConfirmTitle}"], setup.Dialogs.Shown);
        Assert.Equal([ConfirmKind.Destructive], setup.Dialogs.Kinds);
        Assert.False(setup.Settings.Model.Config.IsWriteOnce);
    }

    [Fact]
    public async Task TurningOffWriteOnceWithoutTheApprovalPageSaysSoAndKeepsTheSwitchOn()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        Assert.Null(await model.EnableWriteOnceAsync());
        world.Platform.Opens = false;
        var settings = new SettingsViewModel(model, new FakeUpdater(), new FakeDialogs(), new FakeFiles());

        settings.IsWriteOnce = false;

        Assert.Equal(Text.SettingsWriteOnceNotOpened, settings.WriteOnceError);
        Assert.Equal(Text.SettingsWriteOnceNotOpened, settings.WriteOnceText);
        Assert.True(settings.IsWriteOnce);
        Assert.False(model.WaitingForWriteOnceOff);
    }

    [Fact]
    public async Task TheAccountCardShowsTheAccountSettingsShows()
    {
        var setup = await SettingsAsync();
        using var account = new AccountViewModel(setup.Settings.Model);

        Assert.Equal((setup.Settings.Email, setup.Settings.Initials, setup.Settings.ServerLine), (account.Email, account.Initials, account.ServerLine));
        Assert.Equal($"{setup.Settings.Model.Config.Host} · {setup.Settings.Model.Config.ServerDisplayName}", account.ServerLine);
    }

    [Fact]
    public async Task AnAccountWithoutAnEmailHasNoInitials()
    {
        var world = new AppWorld();
        world.Account.Me = () => Task.FromResult(new AuthInfo("user-1", "Sam", string.Empty, "connection-1"));
        using var account = new AccountViewModel(await world.SignedInAsync());

        Assert.Equal(string.Empty, account.Email);
        Assert.Equal(string.Empty, account.Initials);
    }
}
