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

    private static AppConfig Stored(AppWorld world) => new ConfigStore(world.ConfigFile).Load("test-pc", @"C:\Users\test", DesktopPlatform.Windows);

    private static async Task<Setup> SettingsAsync()
    {
        var model = await new AppWorld().SignedInAsync();
        var updater = new FakeUpdater();
        var dialogs = new FakeDialogs();
        var browser = new FakeFiles();
        return new Setup(new SettingsViewModel(model, updater, dialogs, browser), updater, dialogs, browser);
    }

    private static Task NextChange(SettingsViewModel settings, string property, Func<bool>? matches = null)
    {
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnChanged(object? sender, System.ComponentModel.PropertyChangedEventArgs args)
        {
            if (args.PropertyName != property || matches?.Invoke() == false) return;

            settings.PropertyChanged -= OnChanged;
            changed.TrySetResult();
        }

        settings.PropertyChanged += OnChanged;
        return changed.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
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
        var days15 = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);
        var expected = confirms ? days15 : setup.Settings.RetentionIndex;

        var changed = NextChange(setup.Settings, nameof(SettingsViewModel.RetentionIndex), () => setup.Settings.RetentionIndex == expected);
        setup.Settings.RetentionIndex = days15;
        await changed;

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
        await model.SetRetentionAsync(stored);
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
    public async Task AnUploadLimitThatCouldNotBeWrittenIsNotShownAsSavedAndIsWrittenOnTheNextApply()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");

        settings.Limit.Draft = "700";
        await settings.Limit.ApplyCommand.ExecuteAsync(null);

        Assert.False(settings.Limit.IsSaved);
        Assert.NotNull(settings.Limit.Error);
        Assert.Equal(settings.Model.LastError, settings.Limit.Error);
        Assert.Equal("700", settings.Limit.Draft);
        Assert.True(settings.Limit.IsUnsaved());
        Assert.Equal(0, settings.Model.Config.Throttle.BytesPerSec);

        settings.Limit.Draft = "70";
        settings.Limit.Draft = "700";
        blocker.Delete();
        await settings.Limit.ApplyCommand.ExecuteAsync(null);

        Assert.True(settings.Limit.IsSaved);
        Assert.Null(settings.Limit.Error);
        Assert.False(settings.Limit.IsUnsaved());
        Assert.Equal(UploadLimit.BytesPerSecond("700"), Stored(world).Throttle.BytesPerSec);
    }

    [Fact]
    public async Task CustomRetentionRulesThatCouldNotBeWrittenAreNotShownAsSavedAndAreWrittenOnTheNextApply()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        settings.RetentionIndex = RetentionPresets.All.Length;
        var within = settings.Retention.Fields.Single(field => field.Field == RetentionField.Within);
        within.Draft = " 90d";
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");

        await settings.Retention.ApplyCommand.ExecuteAsync(null);

        Assert.False(settings.Retention.IsSaved);
        Assert.NotNull(settings.Retention.Error);
        Assert.Equal(settings.Model.LastError, settings.Retention.Error);
        Assert.Equal(" 90d", within.Draft);
        Assert.True(settings.Retention.IsDirty);
        Assert.True(settings.Retention.ResetCommand.CanExecute(null));
        Assert.Equal(SnapshotRetention.Standard, settings.Model.Config.SnapshotRetention);

        blocker.Delete();
        await settings.Retention.ApplyCommand.ExecuteAsync(null);

        Assert.True(settings.Retention.IsSaved);
        Assert.Null(settings.Retention.Error);
        Assert.Equal("90d", within.Draft);
        Assert.False(settings.Retention.IsDirty);
        Assert.Equal("90d", Stored(world).SnapshotRetention.Policy?.KeepWithin);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("The settings could not be written.")]
    public async Task EditingCustomRetentionDuringAWriteKeepsTheNewDraft(string? failure)
    {
        var stored = SnapshotRetention.Standard;
        var write = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var retention = new RetentionEditor(() => stored, async submitted =>
        {
            await write.Task;
            if (failure is null) stored = submitted;
            return failure;
        });
        var within = retention.Fields.Single(field => field.Field == RetentionField.Within);
        within.Draft = "90d";

        var saving = retention.ApplyCommand.ExecuteAsync(null);
        within.Draft = "120d";
        write.SetResult();
        await saving;

        Assert.Equal(failure is null ? "90d" : "60d", stored.Policy?.KeepWithin);
        Assert.Equal("120d", within.Draft);
        Assert.Equal(failure, retention.Error);
        Assert.False(retention.IsSaved);
        Assert.True(retention.IsDirty);
    }

    [Fact]
    public async Task PublishingSavedRetentionKeepsEditsMadeWhileApplyWasPending()
    {
        var world = new AppWorld();
        var answer = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs { Answer = answer }, new FakeFiles());
        settings.RetentionIndex = RetentionPresets.All.Length;
        var within = settings.Retention.Fields.Single(field => field.Field == RetentionField.Within);
        within.Draft = "30d";

        var saving = settings.Retention.ApplyCommand.ExecuteAsync(null);
        Assert.False(saving.IsCompleted);
        within.Draft = "90d";
        answer.SetResult(true);
        await saving;

        Assert.Equal("30d", Stored(world).SnapshotRetention.Policy?.KeepWithin);
        Assert.Equal("90d", within.Draft);
        Assert.False(settings.Retention.IsSaved);
        Assert.True(settings.Retention.IsDirty);
        Assert.True(settings.Retention.ResetCommand.CanExecute(null));

        await settings.Retention.ApplyCommand.ExecuteAsync(null);

        Assert.Equal("90d", Stored(world).SnapshotRetention.Policy?.KeepWithin);
        Assert.True(settings.Retention.IsSaved);
        Assert.False(settings.Retention.IsDirty);
    }

    [Fact]
    public async Task ARetentionChoiceThatCouldNotBeWrittenPutsTheStoredChoiceBack()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var before = settings.RetentionIndex;
        Directory.CreateDirectory(world.ConfigFile + ".tmp");

        var changed = NextChange(settings, nameof(SettingsViewModel.RetentionIndex));
        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days90);
        await changed;

        Assert.Equal(before, settings.RetentionIndex);
        Assert.Equal(SnapshotRetention.Standard, settings.Model.Config.SnapshotRetention);
        Assert.NotNull(settings.Model.LastError);
    }

    [Fact]
    public async Task ARetentionChoiceThatCouldNotBeWrittenSaysWhyUntilTheNextChoiceIsWritten()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");
        var days90 = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days90);

        var changed = NextChange(settings, nameof(SettingsViewModel.RetentionIndex), () => settings.HasRetentionError);
        settings.RetentionIndex = days90;
        await changed;

        Assert.NotNull(settings.RetentionError);
        Assert.True(settings.HasRetentionError);
        Assert.Equal(settings.Model.LastError, settings.RetentionError);

        blocker.Delete();
        settings.RetentionIndex = days90;

        Assert.Null(settings.RetentionError);
        await settings.WaitForRetentionAsync();
        Assert.Null(settings.RetentionError);
        Assert.False(settings.HasRetentionError);
        Assert.Equal(RetentionPreset.Days90.Retention(), Stored(world).SnapshotRetention);
    }

    [Fact]
    public async Task ApplyingCustomRulesClearsTheErrorOfAPresetThatCouldNotBeWritten()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        settings.RetentionIndex = RetentionPresets.All.Length;
        settings.Retention.Fields.Single(field => field.Field == RetentionField.Within).Draft = "120d";
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");
        var changed = NextChange(settings, nameof(SettingsViewModel.RetentionIndex), () => settings.HasRetentionError);
        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days90);
        await changed;

        blocker.Delete();
        await settings.Retention.ApplyCommand.ExecuteAsync(null);

        Assert.Null(settings.RetentionError);
        Assert.True(settings.Retention.IsSaved);
        Assert.Equal("120d", Stored(world).SnapshotRetention.Policy?.KeepWithin);
    }

    [Fact]
    public async Task APresetWriteThatFailsAfterTheUserLeftThePresetSaysNothing()
    {
        var world = new AppWorld(secrets => new AppModelTests.BackgroundStore(secrets));
        var model = await world.SignedInAsync();
        var store = (AppModelTests.BackgroundStore)world.Account.Secrets;
        using var settings = new SettingsViewModel(model, new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = release.Task;
        model.Logout();
        try
        {
            await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);
            settings.RetentionIndex = RetentionPresets.All.Length;
            Directory.CreateDirectory(world.ConfigFile + ".tmp");
        }
        finally
        {
            release.SetResult();
        }

        await settings.WaitForRetentionAsync();

        Assert.NotNull(model.LastError);
        Assert.Equal(SnapshotRetention.Standard, model.Config.SnapshotRetention);
        Assert.Null(settings.RetentionError);
        Assert.True(settings.IsEditingCustomRetention);
    }

    [Fact]
    public async Task APresetWriteThatFailsAfterWriteOnceLockedTheChoiceSaysNothingUnderIt()
    {
        var world = new AppWorld(secrets => new AppModelTests.BackgroundStore(secrets));
        var model = await world.SignedInAsync();
        var store = (AppModelTests.BackgroundStore)world.Account.Secrets;
        using var settings = new SettingsViewModel(model, new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var shown = new List<string>();
        settings.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(SettingsViewModel.RetentionError) && settings.RetentionError is { } error) shown.Add(error);
        };
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        store.DeletesWaitFor = release.Task;
        model.Logout();
        try
        {
            await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);
            model.UpdateConfig(config => config with { WriteOnce = true });
            Directory.CreateDirectory(world.ConfigFile + ".tmp");
        }
        finally
        {
            release.SetResult();
        }

        await settings.WaitForRetentionAsync();

        Assert.NotNull(model.LastError);
        Assert.Empty(shown);
        Assert.Null(settings.RetentionError);
    }

    [Fact]
    public async Task CustomRulesAppliedWhileAPresetIsAskedAboutShowOnlyTheirOwnError()
    {
        var world = new AppWorld();
        var answer = new TaskCompletionSource<bool>();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs { Answer = answer }, new FakeFiles());
        settings.RetentionIndex = RetentionPresets.All.Length;
        settings.Retention.Fields.Single(field => field.Field == RetentionField.Within).Draft = "120d";
        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);
        var apply = settings.Retention.ApplyCommand.ExecuteAsync(null);
        Directory.CreateDirectory(world.ConfigFile + ".tmp");

        answer.SetResult(true);
        await apply;

        Assert.Null(settings.RetentionError);
        Assert.NotNull(settings.Retention.Error);
        Assert.Equal(settings.Model.LastError, settings.Retention.Error);
    }

    [Fact]
    public async Task TurningOnWriteOnceClearsTheErrorOfARetentionChoiceItLocks()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");
        var changed = NextChange(settings, nameof(SettingsViewModel.RetentionIndex), () => settings.HasRetentionError);
        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days90);
        await changed;
        blocker.Delete();

        settings.Model.UpdateConfig(config => config with { WriteOnce = true });

        Assert.Null(settings.RetentionError);
        Assert.False(settings.HasRetentionError);
    }

    [Fact]
    public async Task SelectingTheOriginalRetentionWhileAWriteIsPendingRestoresIt()
    {
        var world = new AppWorld(secrets => new AppModelTests.BackgroundStore(secrets));
        var model = await world.SignedInAsync();
        var store = (AppModelTests.BackgroundStore)world.Account.Secrets;
        using var settings = new SettingsViewModel(model, new FakeUpdater(), new FakeDialogs { Confirms = true }, new FakeFiles());
        var original = settings.RetentionIndex;
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var restored = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var temporary = RetentionPreset.Days15.Retention();
        var changed = false;
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName != nameof(model.Config)) return;
            changed |= model.Config.SnapshotRetention == temporary;
            if (changed && model.Config.SnapshotRetention == SnapshotRetention.Standard) restored.TrySetResult();
        };
        store.DeletesWaitFor = release.Task;
        model.Logout();
        try
        {
            await store.DeleteAsked.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);
            Assert.Equal(SnapshotRetention.Standard, model.Config.SnapshotRetention);
            settings.RetentionIndex = original;
        }
        finally
        {
            release.SetResult();
        }

        await restored.Task.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal(SnapshotRetention.Standard, Stored(world).SnapshotRetention);
        Assert.Equal(original, settings.RetentionIndex);
    }

    [Fact]
    public async Task APresetThatCouldNotBeWrittenGoesBackToTheCustomRulesBeingEdited()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        settings.RetentionIndex = RetentionPresets.All.Length;
        var within = settings.Retention.Fields.Single(field => field.Field == RetentionField.Within);
        within.Draft = "120d";
        Directory.CreateDirectory(world.ConfigFile + ".tmp");

        var changed = NextChange(settings, nameof(SettingsViewModel.RetentionIndex));
        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days90);
        await changed;

        Assert.True(settings.IsEditingCustomRetention);
        Assert.Equal(RetentionPresets.All.Length, settings.RetentionIndex);
        Assert.Equal("120d", within.Draft);
        Assert.True(settings.Retention.IsDirty);
        Assert.Equal(SnapshotRetention.Standard, settings.Model.Config.SnapshotRetention);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CustomRulesStayBeingEditedUntilAShorterPresetIsConfirmed(bool confirms)
    {
        var setup = await SettingsAsync();
        var settings = setup.Settings;
        var answer = new TaskCompletionSource<bool>();
        setup.Dialogs.Answer = answer;
        settings.RetentionIndex = RetentionPresets.All.Length;
        var within = settings.Retention.Fields.Single(field => field.Field == RetentionField.Within);
        within.Draft = "120d";
        var days15 = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);

        settings.RetentionIndex = days15;

        Assert.True(settings.IsEditingCustomRetention);
        Assert.True(settings.Retention.IsDirty);

        var changed = NextChange(settings, confirms ? nameof(SettingsViewModel.IsEditingCustomRetention) : nameof(SettingsViewModel.RetentionIndex));
        answer.SetResult(confirms);
        await changed;

        Assert.Equal(confirms ? RetentionPreset.Days15.Retention() : SnapshotRetention.Standard, settings.Model.Config.SnapshotRetention);
        Assert.Equal(confirms ? days15 : RetentionPresets.All.Length, settings.RetentionIndex);
        Assert.Equal(!confirms, settings.IsEditingCustomRetention);
        Assert.Equal(confirms ? "15d" : "120d", within.Draft);
    }

    [Fact]
    public async Task ChoosingTheSavedPresetDropsTheCustomRulesBeingEdited()
    {
        var settings = (await SettingsAsync()).Settings;
        settings.RetentionIndex = RetentionPresets.All.Length;
        var within = settings.Retention.Fields.Single(field => field.Field == RetentionField.Within);
        var stored = within.Draft;
        within.Draft = "120d";

        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPresets.Standard);

        Assert.False(settings.IsEditingCustomRetention);
        Assert.False(settings.Retention.IsDirty);
        Assert.Equal(stored, within.Draft);
        Assert.Equal(SnapshotRetention.Standard, settings.Model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task QuietHoursThatCouldNotBeWrittenSaySoUntilTheyAre()
    {
        var world = new AppWorld();
        using var settings = new SettingsViewModel(await world.SignedInAsync(), new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var blocker = Directory.CreateDirectory(world.ConfigFile + ".tmp");

        settings.FullSpeedAtNight = true;
        await settings.WaitForQuietHoursAsync();

        Assert.NotNull(settings.QuietError);
        Assert.Equal(settings.Model.LastError, settings.QuietError);
        Assert.False(settings.FullSpeedAtNight);

        blocker.Delete();
        settings.FullSpeedAtNight = true;
        await settings.WaitForQuietHoursAsync();

        Assert.Null(settings.QuietError);
        Assert.Equal(QuietHours.Default.Text, Stored(world).Throttle.QuietHours);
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
