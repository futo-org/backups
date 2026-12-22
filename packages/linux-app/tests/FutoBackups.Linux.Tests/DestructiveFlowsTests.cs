using System.ComponentModel;
using System.Globalization;
using System.Reflection;

using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class DestructiveFlowsTests : IAsyncDisposable
{
    private const string MockRepository = "0b6a1f6e-3c1d-4c2a-9f7e-5d4b3a2c1e0f";
    private const string StillLinkedWithOthers = "PcStillLinked+others";
    private const string Finished = "Finished";

    private static readonly FieldInfo PropertyChangedField = typeof(ObservableObject).GetField(nameof(ObservableObject.PropertyChanged), BindingFlags.Instance | BindingFlags.NonPublic)!;

    private readonly string directory = Directory.CreateTempSubdirectory("futo-destructive-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");

    public DestructiveFlowsTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    [Theory]
    [InlineData(ChangeKeyStep.Explain, new[] { ChangeRecoveryKeyDialog.ExplainPage })]
    [InlineData(ChangeKeyStep.Save, new[] { ChangeRecoveryKeyDialog.ExplainPage, ChangeRecoveryKeyDialog.SavePage })]
    [InlineData(ChangeKeyStep.Confirm, new[] { ChangeRecoveryKeyDialog.ExplainPage, ChangeRecoveryKeyDialog.SavePage, ChangeRecoveryKeyDialog.ConfirmPage })]
    [InlineData(ChangeKeyStep.Applying, new[] { ChangeRecoveryKeyDialog.ApplyingPage })]
    [InlineData(ChangeKeyStep.Done, new[] { ChangeRecoveryKeyDialog.ResultPage })]
    [InlineData(ChangeKeyStep.Failed, new[] { ChangeRecoveryKeyDialog.ResultPage })]
    public void EveryKeyChangeStepHasItsNavigationStack(ChangeKeyStep step, string[] stack) =>
        Assert.Equal(stack, ChangeRecoveryKeyDialog.Wanted(step));

    [Fact]
    public void TheKeyChangeStackPushesForwardPopsForViewAgainAndReplacesOtherwise()
    {
        var explain = ChangeRecoveryKeyDialog.Wanted(ChangeKeyStep.Explain);
        var save = ChangeRecoveryKeyDialog.Wanted(ChangeKeyStep.Save);
        var confirm = ChangeRecoveryKeyDialog.Wanted(ChangeKeyStep.Confirm);
        var applying = ChangeRecoveryKeyDialog.Wanted(ChangeKeyStep.Applying);
        var result = ChangeRecoveryKeyDialog.Wanted(ChangeKeyStep.Done);

        Assert.Equal(StackMove.None, ChangeRecoveryKeyDialog.Move(explain, explain));
        Assert.Equal(StackMove.Push, ChangeRecoveryKeyDialog.Move(explain, save));
        Assert.Equal(StackMove.Push, ChangeRecoveryKeyDialog.Move(save, confirm));
        Assert.Equal(StackMove.Pop, ChangeRecoveryKeyDialog.Move(confirm, save));
        Assert.Equal(StackMove.Replace, ChangeRecoveryKeyDialog.Move(confirm, applying));
        Assert.Equal(StackMove.Replace, ChangeRecoveryKeyDialog.Move(applying, confirm));
        Assert.Equal(StackMove.Replace, ChangeRecoveryKeyDialog.Move(applying, result));
    }

    [Fact]
    public async Task TheKeyChangeCannotBeClosedWhileItApplies()
    {
        var model = await ModelAsync();
        var change = new ChangeRecoveryKeyViewModel(model);
        var seen = new List<(ChangeKeyStep Step, bool Closes, string Close, string Primary)>();
        change.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(ChangeRecoveryKeyViewModel.Step))
            {
                seen.Add((change.Step, ChangeRecoveryKeyDialog.Closes(change), change.CloseText, change.PrimaryText));
            }
        };

        Assert.True(ChangeRecoveryKeyDialog.Closes(change));
        await change.PrimaryCommand.ExecuteAsync(null);
        change.Saved = true;
        await change.PrimaryCommand.ExecuteAsync(null);
        change.Typed = "0000";
        await change.PrimaryCommand.ExecuteAsync(null);
        Assert.True(change.IsMismatched);
        Assert.True(ChangeRecoveryKeyDialog.Closes(change));
        change.Typed = change.NewKey;
        await change.PrimaryCommand.ExecuteAsync(null);

        Assert.Equal(
            [
                (ChangeKeyStep.Save, true, Text.CommonCancel, Text.CommonContinue),
                (ChangeKeyStep.Confirm, true, Text.CommonCancel, Text.SettingsChangeKeyButton),
                (ChangeKeyStep.Applying, false, string.Empty, string.Empty),
                (ChangeKeyStep.Failed, true, Text.CommonClose, string.Empty),
            ],
            seen);
    }

    [Fact]
    public async Task UnlinkingResetsThisComputerAndTheDisposedSettingsViewModelKeepsNoSubscribers()
    {
        var model = await ModelAsync(linked: true);
        Assert.True(model.SignedIn);
        Assert.True(model.HasMasterKey);
        Assert.Equal(MockRepository, model.Config.RepositoryId);
        var updater = new LinuxUpdater(model);
        var modelBefore = Subscribers(model);
        var updaterBefore = Subscribers(updater);
        var settings = new SettingsViewModel(model, updater, new Refusing(), new NoBrowser());
        var page = new Bindings();
        page.On(settings, nameof(SettingsViewModel.IsKeyHidden), () => { });
        page.OnAny(settings, () => { });
        Assert.True(Subscribers(model) > modelBefore);
        Assert.Equal(2, Subscribers(settings));

        var unlink = new UnlinkViewModel(model) { Confirmed = true };
        await unlink.UnlinkCommand.ExecuteAsync(null);
        page.Dispose();
        settings.Dispose();

        Assert.True(unlink.IsFinished);
        Assert.False(model.SignedIn);
        Assert.Null(model.Config.RepositoryId);
        Assert.Null(model.ConfigLoadFailure);
        Assert.Equal(0, Subscribers(settings));
        Assert.Equal(modelBefore, Subscribers(model));
        Assert.Equal(updaterBefore, Subscribers(updater));
    }

    [Fact]
    public async Task APartialResetSaysWhatStayedBehindOnACardThatCanBeDismissed()
    {
        var model = await ModelAsync();
        MockServices.Arm(MockServices.ResetLeavesSecrets);

        var unlink = new UnlinkViewModel(model) { Confirmed = true };
        await unlink.UnlinkCommand.ExecuteAsync(null);
        using var failure = new StartupFailureViewModel(model);

        Assert.True(unlink.IsFinished);
        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotRemoveEverything, Text.ResetCredentialManagerItems), model.ConfigLoadFailure);
        Assert.True(failure.CanDismiss);
        failure.DismissCommand.Execute(null);
        Assert.Null(model.ConfigLoadFailure);
    }

    [Fact]
    public async Task EveryBackupDeletionStateShowsOnlyItsOwnSections()
    {
        var seen = new Dictionary<string, Sections>();
        await DeleteAsync(seen, [], (_, model) => Eventually(() => model.BackupDeletion is BackupDeletionState.ConfirmingInBrowser), delete => delete.Close());
        await DeleteAsync(seen, [MockServices.DeleteAlreadyGone, MockServices.DeleteConnectionFails], (_, model) => Eventually(() => model.BackupDeletion is BackupDeletionState.PcStillLinked), delete => delete.SecondaryCommand.Execute(null));
        await DeleteAsync(seen, [MockServices.DeleteAlreadyGone, MockServices.DeleteKeepsConnection], (_, model) => Eventually(() => model.BackupDeletion is BackupDeletionState.PcStillLinked), delete => delete.Close());
        await DeleteAsync(seen, [MockServices.DeleteTimesOut], (_, model) => Eventually(() => model.BackupDeletion is BackupDeletionState.Failed), delete => delete.Close());

        Assert.Equal(new Sections(Text.SettingsDeleteBackupDialogTitle, true, null, false, null, string.Empty, false, Text.SettingsDeleteBackupButtonShort, string.Empty, Text.CommonCancel), seen[nameof(BackupDeletionState.Idle)]);
        Assert.Equal(new Sections(null, false, Text.SettingsDeleteBackupOpeningBrowser, false, null, string.Empty, false, string.Empty, string.Empty, Text.CommonCancel), seen[nameof(BackupDeletionState.Starting)]);
        Assert.Equal(new Sections(Text.SettingsDeleteBackupConfirmTitle, false, null, true, null, string.Empty, false, string.Empty, Text.SettingsDeleteBackupOpenAgain, Text.CommonCancel), seen[nameof(BackupDeletionState.ConfirmingInBrowser)]);
        Assert.Equal(new Sections(null, false, Text.SettingsDeleteBackupRemovingPc, false, null, string.Empty, false, string.Empty, string.Empty, string.Empty), seen[nameof(BackupDeletionState.RemovingThisPc)]);
        Assert.Equal(new Sections(Text.SettingsDeleteBackupDeletedTitle, false, null, false, Text.SettingsDeleteBackupStillLinked, string.Empty, true, Text.SettingsDeleteBackupClearAnyway, Text.CommonTryAgain, Text.CommonClose), seen[nameof(BackupDeletionState.PcStillLinked)]);
        Assert.Equal(new Sections(Text.SettingsDeleteBackupDeletedTitle, false, null, false, Text.SettingsDeleteBackupOtherBackups, "old-desktop", false, Text.SettingsDeleteBackupClearAnyway, string.Empty, Text.CommonClose), seen[StillLinkedWithOthers]);
        Assert.Equal(new Sections(Text.SettingsDeleteBackupFailedTitle, false, null, false, Text.ErrorDeleteTimedOut, string.Empty, false, string.Empty, Text.CommonTryAgain, Text.CommonClose), seen[nameof(BackupDeletionState.Failed)]);
        Assert.Contains("could not confirm the deletion", seen[nameof(BackupDeletionState.Failed)].Message, StringComparison.Ordinal);
        Assert.True(seen.ContainsKey(Finished));
    }

    [Fact]
    public async Task ClearingLocalDataAfterADeletionCannotBeClosedOrRetriedUntilItFinishes()
    {
        var model = await ModelAsync();
        model.UpdateConfig(config => config with { RepositoryId = MockRepository });
        MockServices.Arm(MockServices.DeleteAlreadyGone);
        MockServices.Arm(MockServices.DeleteKeepsConnection);
        using var delete = new DeleteBackupViewModel(model, new NoBrowser()) { Understood = true };
        await delete.PrimaryCommand.ExecuteAsync(null);
        await Eventually(() => model.BackupDeletion is BackupDeletionState.PcStillLinked);
        var whileClearing = new List<(bool Closes, bool Clearing, bool CanUsePrimary)>();
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.IsResetting) && model.IsResetting)
            {
                whileClearing.Add((DeleteBackupDialog.Closes(delete), DeleteBackupDialog.IsClearing(delete), delete.CanUsePrimary));
            }
        };

        Assert.True(DeleteBackupDialog.Closes(delete));
        Assert.True(delete.CanUsePrimary);
        Assert.False(DeleteBackupDialog.IsClearing(delete));
        await delete.PrimaryCommand.ExecuteAsync(null);

        Assert.Equal([(false, true, false)], whileClearing);
        Assert.False(DeleteBackupDialog.IsClearing(delete));
        Assert.False(model.SignedIn);
        File.Delete(Path.Combine(MockServices.Folder, MockServices.DeleteKeepsConnection));
        File.Delete(Path.Combine(MockServices.Folder, MockServices.DeleteAlreadyGone));
    }

    [Fact]
    public async Task QuittingWaitsForALocalResetThatIsStillRunning()
    {
        var reset = new Resetting { IsRunning = true };

        var settling = LocalReset.SettledAsync(reset, () => reset.IsRunning);
        Assert.False(settling.IsCompleted);
        reset.IsRunning = false;

        await settling;
        Assert.True(LocalReset.SettledAsync(reset, () => reset.IsRunning).IsCompletedSuccessfully);
        Assert.Equal(0, Subscribers(reset));
    }

    [Fact]
    public async Task AnUnlinkCountsAsALocalResetInProgress()
    {
        var model = await ModelAsync();
        Assert.False(LocalReset.IsRunning(model));
        var seen = new List<bool>();
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName is nameof(AppModel.IsResetting) or nameof(AppModel.BackupDeletion))
            {
                seen.Add(LocalReset.IsRunning(model));
            }
        };

        var unlink = new UnlinkViewModel(model) { Confirmed = true };
        await unlink.UnlinkCommand.ExecuteAsync(null);

        Assert.True(seen[0]);
        Assert.False(LocalReset.IsRunning(model));
        Assert.True(LocalReset.SettledAsync(model).IsCompletedSuccessfully);
    }

    [Fact]
    public async Task ADeletedBackupsPendingConnectionRemovalAndLocalResetBothKeepQuitWaiting()
    {
        var model = await ModelAsync();
        model.UpdateConfig(config => config with { RepositoryId = MockRepository });
        MockServices.Arm(MockServices.DeleteAlreadyGone);
        MockServices.Arm(MockServices.DeleteSlow);
        var removing = new TaskCompletionSource<(bool Resetting, bool Running, bool AlreadySettled, Task Settling)>(TaskCreationOptions.RunContinuationsAsynchronously);
        var resetting = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(AppModel.BackupDeletion) && model.BackupDeletion is BackupDeletionState.RemovingThisPc)
            {
                var settling = LocalReset.SettledAsync(model);
                removing.TrySetResult((model.IsResetting, LocalReset.IsRunning(model), settling.IsCompleted, settling));
            }
            else if (args.PropertyName == nameof(AppModel.IsResetting) && model.IsResetting && removing.Task.IsCompletedSuccessfully)
            {
                resetting.TrySetResult(!removing.Task.Result.Settling.IsCompleted);
            }
        };

        model.StartBackupDeletion();

        var timeout = TimeSpan.FromSeconds(20);
        var cancellation = TestContext.Current.CancellationToken;
        var (isResetting, isRunning, alreadySettled, settled) = await removing.Task.WaitAsync(timeout, cancellation);
        Assert.True(await resetting.Task.WaitAsync(timeout, cancellation));
        await settled.WaitAsync(timeout, cancellation);
        Assert.False(isResetting);
        Assert.True(isRunning);
        Assert.False(alreadySettled);
        Assert.False(LocalReset.IsRunning(model));
        Assert.False(model.SignedIn);
    }

    [Fact]
    public async Task OnlyTheLatestLaunchOfALinkReportsWhetherItOpened()
    {
        var launches = new LinkLaunches();
        var settled = new List<(string Url, bool Opened)>();
        launches.Settled += (url, opened) => settled.Add((url.AbsoluteUri, opened));
        var deletion = new Uri("https://futo.cloud/delete");
        var writeOnce = new Uri("https://futo.cloud/disable-write-once");
        var first = new TaskCompletionSource<bool>();
        var second = new TaskCompletionSource<bool>();
        var third = new TaskCompletionSource<bool>();
        var other = new TaskCompletionSource<bool>();
        var pending = new Queue<TaskCompletionSource<bool>>([first, second, third]);

        var firstLaunch = launches.OpenAsync(deletion, _ => pending.Dequeue().Task);
        var secondLaunch = launches.OpenAsync(deletion, _ => pending.Dequeue().Task);
        var otherLaunch = launches.OpenAsync(writeOnce, _ => other.Task);
        second.SetResult(false);
        await secondLaunch;
        var thirdLaunch = launches.OpenAsync(deletion, _ => pending.Dequeue().Task);
        first.SetResult(true);
        await firstLaunch;
        other.SetResult(true);
        await otherLaunch;
        third.SetResult(true);
        await thirdLaunch;

        Assert.Equal([(deletion.AbsoluteUri, false), (writeOnce.AbsoluteUri, true), (deletion.AbsoluteUri, true)], settled);
    }

    [Fact]
    public async Task AnUnlinkKeyCanBeHiddenAndRevealedAgain()
    {
        var model = await ModelAsync();
        var unlink = new UnlinkViewModel(model);
        await unlink.RevealKeyCommand.ExecuteAsync(null);
        Assert.True(unlink.IsKeyRevealed);

        unlink.HideRecoveryKey();

        Assert.True(unlink.IsKeyHidden);
        Assert.Null(unlink.RevealedKey);
        await unlink.RevealKeyCommand.ExecuteAsync(null);
        Assert.True(unlink.IsKeyRevealed);
    }

    [Fact]
    public async Task TheDestructiveDialogsOpenThroughTheirHooks()
    {
        var opened = new List<string>();
        var dialogs = new LinuxDialogs(new WindowHost())
        {
            ShowChangeRecoveryKey = () => Opened(opened, "change-key"),
            ShowUnlink = () => Opened(opened, "unlink"),
            ShowDeleteBackup = () => Opened(opened, "delete"),
        };

        await dialogs.ShowChangeRecoveryKeyAsync();
        await dialogs.ShowUnlinkAsync();
        await dialogs.ShowDeleteBackupAsync();

        Assert.Equal(["change-key", "unlink", "delete"], opened);
    }

    private static Task Opened(List<string> opened, string name)
    {
        opened.Add(name);
        return Task.CompletedTask;
    }

    private static int Subscribers(INotifyPropertyChanged source) => (PropertyChangedField.GetValue(source) as Delegate)?.GetInvocationList().Length ?? 0;

    private static async Task Eventually(Func<bool> condition)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        while (!condition())
        {
            await Task.Delay(20, deadline.Token);
        }
    }

    private async Task<AppModel> ModelAsync(bool linked = false)
    {
        var platform = new StubPlatform(directory);
        if (linked)
        {
            var store = new ConfigStore(Path.Combine(MockServices.Folder, "config.json"));
            store.Save(AppConfig.Defaults(platform.ComputerName, platform.Home, platform.Desktop) with
            {
                RepositoryId = MockRepository,
                RecoveryKeyConfirmedAt = DateTimeOffset.UtcNow,
            });
        }

        var model = MockServices.Model(platform);
        models.Add(model);
        if (linked)
        {
            var account = (IAccountService)typeof(AppModel).GetField("account", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(model)!;
            account.Secrets.Set(SecretKey.AccessToken, "mock-token");
            account.Secrets.Set(SecretKey.MasterKey, RepositoryKeys.GenerateMasterKey());
        }

        await model.StartAsync();
        return model;
    }

    private async Task DeleteAsync(Dictionary<string, Sections> seen, string[] triggers, Func<DeleteBackupViewModel, AppModel, Task> reached, Action<DeleteBackupViewModel> leave)
    {
        var model = await ModelAsync();
        model.UpdateConfig(config => config with { RepositoryId = MockRepository });
        foreach (var trigger in triggers)
        {
            MockServices.Arm(trigger);
        }

        using var delete = new DeleteBackupViewModel(model, new NoBrowser());
        void Record()
        {
            lock (seen)
            {
                var name = delete.IsFinished ? Finished : model.BackupDeletion is BackupDeletionState.PcStillLinked { OtherRepositories.Count: > 0 } ? StillLinkedWithOthers : model.BackupDeletion.GetType().Name;
                seen.TryAdd(name, Sections.Of(delete));
            }
        }

        Record();
        model.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName is nameof(AppModel.BackupDeletion) or nameof(AppModel.IsResetting))
            {
                Record();
            }
        };
        delete.Understood = true;
        await delete.PrimaryCommand.ExecuteAsync(null);
        await reached(delete, model);
        leave(delete);
        await Eventually(() => !model.BackupDeletion.IsRunning && !model.IsResetting);
        foreach (var trigger in triggers)
        {
            File.Delete(Path.Combine(MockServices.Folder, trigger));
        }
    }

    private sealed record Sections(string? Title, bool Intro, string? Progress, bool Confirming, string? Message, string Others, bool Detail, string Primary, string Secondary, string Close)
    {
        public static Sections Of(DeleteBackupViewModel delete) => new(
            delete.Title,
            delete.IsIntroducing,
            delete.ShowsProgress ? delete.ProgressText : null,
            delete.IsConfirmingInBrowser,
            delete.HasMessage ? delete.Message : null,
            delete.HasOtherBackups ? string.Join(',', delete.OtherBackups) : string.Empty,
            delete.HasDetail,
            delete.PrimaryText,
            delete.SecondaryText,
            delete.CloseText);
    }

    private sealed class Resetting : ObservableObject
    {
        private bool isRunning;

        public bool IsRunning
        {
            get => isRunning;
            set => SetProperty(ref isRunning, value);
        }
    }

    private sealed class Refusing : IDialogs
    {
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
    }

    private sealed class NoBrowser : IBrowser
    {
        public void Open(Uri url)
        {
        }
    }
}
