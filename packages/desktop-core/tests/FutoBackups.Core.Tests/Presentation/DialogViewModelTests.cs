using FutoBackups.Core.Api;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Core.Tests.Presentation;

public class DialogViewModelTests
{
    private static readonly BackupWarnings Warnings = new([new BackupWarning(@"C:\Users\test\Documents\a.pst", "locked"), new BackupWarning(@"C:\Users\test\Documents\b.pst", "locked")], 2);

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CopyingTheWarningsSaysWhetherTheClipboardTookThem(bool copies)
    {
        var files = new FakeFiles { Copies = copies };
        using var warnings = new WarningsViewModel(await new AppWorld().SignedInAsync(), Warnings, files);

        warnings.CopyCommand.Execute(null);

        Assert.Equal([$"copy {Warnings.ListText()}"], files.Calls);
        Assert.Equal(copies ? Text.CommonCopied : Text.CommonCopyFailed, warnings.CopyLabel);
    }

    [Fact]
    public async Task ExcludingEveryWarnedFileLeavesNothingToExclude()
    {
        using var warnings = new WarningsViewModel(await new AppWorld().SignedInAsync(), Warnings, new FakeFiles());

        warnings.ExcludeAllCommand.Execute(null);

        Assert.All(warnings.Rows, row => Assert.True(row.IsExcluded));
        Assert.False(warnings.CanExcludeAll);
    }

    [Fact]
    public async Task SelectedExclusionsAreRemovedTogether()
    {
        var model = await new AppWorld().SignedInAsync();
        model.AddExclusionPattern("*.iso");
        model.AddExclusionPattern("*.zip");
        model.AddExclusionPattern("*.tmp");
        using var exclusions = new ExclusionListViewModel(model);

        exclusions.Select(exclusions.Rows.Where(row => row.Pattern is "*.iso" or "*.zip"));
        exclusions.RemoveSelectedCommand.Execute(null);

        Assert.Equal(["*.tmp"], exclusions.Rows.Select(row => row.Pattern));
        Assert.False(exclusions.HasSelection);
    }

    [Theory]
    [InlineData("not a url", true)]
    [InlineData("https://backups.example.com/.well-known/yucca.json", false)]
    public async Task OnlyAWebAddressCanBecomeTheServer(string draft, bool invalid)
    {
        var model = await new AppWorld().SignedInAsync();
        var editor = new ServerEditorViewModel(model) { Draft = draft };

        editor.ApplyCommand.Execute(null);

        Assert.Equal(invalid, editor.IsInvalid);
        Assert.Equal(invalid ? AppConfig.ProductionServerUrl : new Uri(draft), model.Config.ServerUrl);
    }

    [Fact]
    public async Task AStartupFailureCanBeReportedOnceSignedIn()
    {
        var model = new AppWorld().Model("restic is missing.");
        await model.StartAsync();
        using var failure = new StartupFailureViewModel(model);

        await failure.SendCommand.ExecuteAsync(null);

        Assert.True(failure.HasFailure);
        Assert.Equal(Text.StartupReportSent, failure.ReportText);
        Assert.False(failure.CanSend);
    }

    [Fact]
    public async Task ANewRecoveryKeyIsConfirmedBeforeItIsApplied()
    {
        var world = new AppWorld();
        var change = new ChangeRecoveryKeyViewModel(await world.SignedInAsync());

        await change.PrimaryCommand.ExecuteAsync(null);
        change.Saved = true;
        await change.PrimaryCommand.ExecuteAsync(null);
        change.Typed = "not the key";
        await change.PrimaryCommand.ExecuteAsync(null);

        Assert.Equal(ChangeKeyStep.Confirm, change.Step);
        Assert.True(change.IsMismatched);
        Assert.Equal(0, world.Platform.OwnerChecks);
        Assert.Equal(0, world.Engine.KeyChanges);

        change.Typed = change.NewKey;
        await change.PrimaryCommand.ExecuteAsync(null);

        Assert.Equal(ChangeKeyStep.Done, change.Step);
        Assert.Equal(1, world.Platform.OwnerChecks);
        Assert.Equal(1, world.Engine.KeyChanges);
    }

    [Fact]
    public async Task ARetentionRuleThatCannotBeReadIsMarkedAndNothingIsRequested()
    {
        var requested = new List<SnapshotRetention>();
        var editor = new RetentionEditor(() => SnapshotRetention.Standard, retention =>
        {
            requested.Add(retention);
            return Task.FromResult<string?>(null);
        });

        editor.Fields.Single(field => field.Field == RetentionField.Last).Draft = "lots";
        await editor.ApplyCommand.ExecuteAsync(null);

        Assert.True(editor.Fields.Single(field => field.Field == RetentionField.Last).HasError);
        Assert.Empty(requested);
    }

    [Fact]
    public async Task ResettingCustomRetentionRulesPutsTheSavedRulesBack()
    {
        var editor = new RetentionEditor(() => SnapshotRetention.Standard, _ => Task.FromResult<string?>(null));
        var within = editor.Fields.Single(field => field.Field == RetentionField.Within);
        var last = editor.Fields.Single(field => field.Field == RetentionField.Last);
        Assert.False(editor.IsDirty);
        Assert.False(editor.ResetCommand.CanExecute(null));

        within.Draft = " 60d ";
        Assert.False(editor.IsDirty);
        last.Draft = "lots";
        await editor.ApplyCommand.ExecuteAsync(null);

        Assert.True(last.HasError);
        Assert.True(editor.IsDirty);
        Assert.True(editor.ResetCommand.CanExecute(null));

        editor.ResetCommand.Execute(null);

        Assert.Equal(("60d", string.Empty), (within.Draft, last.Draft));
        Assert.False(last.HasError);
        Assert.False(editor.IsDirty);
        Assert.False(editor.ResetCommand.CanExecute(null));
    }

    [Fact]
    public void SavedRulesWithSurroundingWhitespaceAreNotUnsaved()
    {
        var stored = new SnapshotRetention(new RetentionPolicy { KeepWithinDaily = " 7d " });
        var editor = new RetentionEditor(() => stored, _ => Task.FromResult<string?>(null));
        var daily = editor.Fields.Single(field => field.Field == RetentionField.Daily);
        Assert.False(editor.IsDirty);

        daily.Draft = "8d";
        Assert.True(editor.IsDirty);

        editor.ResetCommand.Execute(null);

        Assert.False(editor.IsDirty);
        Assert.False(editor.ResetCommand.CanExecute(null));
    }

    [Fact]
    public async Task RetentionRulesThatWereNotAppliedStayUnsaved()
    {
        var editor = new RetentionEditor(() => SnapshotRetention.Standard, _ => Task.FromResult<string?>(null));
        editor.Fields.Single(field => field.Field == RetentionField.Within).Draft = "7d";

        await editor.ApplyCommand.ExecuteAsync(null);

        Assert.False(editor.IsSaved);
        Assert.False(editor.HasError);
        Assert.True(editor.IsDirty);
    }

    [Fact]
    public async Task ATextChangeIsUnsavedWhileItIsBeingWrittenAndAfterItFails()
    {
        var stored = "Office";
        var reply = new TaskCompletionSource<string?>();
        var setting = new TextSetting(() => stored, async text =>
        {
            var error = await reply.Task;
            stored = error is null ? text : stored;
            return error;
        });
        Assert.False(setting.IsUnsaved());

        setting.Draft = "Study";
        Assert.True(setting.IsUnsaved());
        var applying = setting.ApplyCommand.ExecuteAsync(null);
        setting.Draft = "Office";
        Assert.True(setting.IsUnsaved());
        setting.Draft = "Study";
        reply.SetResult("refused");
        await applying;

        Assert.True(setting.IsUnsaved());
        Assert.Equal(("Study", "refused"), (setting.Draft, setting.Error));

        reply = new TaskCompletionSource<string?>();
        reply.SetResult(null);
        await setting.ApplyCommand.ExecuteAsync(null);

        Assert.False(setting.IsUnsaved());
        Assert.True(setting.IsSaved);
    }

    [Fact]
    public async Task TextChangesAppliedQuicklyAreWrittenInOrderAndTheLastOneSticks()
    {
        var stored = "Office";
        var first = new TaskCompletionSource();
        var writes = new List<string>();
        var setting = new TextSetting(() => stored, async text =>
        {
            writes.Add(text);
            if (writes.Count == 1)
            {
                await first.Task;
            }

            stored = text;
            return null;
        });

        setting.Draft = "Study";
        var slow = setting.ApplyCommand.ExecuteAsync(null);
        setting.Draft = "Studio";
        var fast = setting.ApplyCommand.ExecuteAsync(null);
        Assert.Equal(["Study"], writes);
        first.SetResult();
        await Task.WhenAll(slow, fast);

        Assert.Equal(["Study", "Studio"], writes);
        Assert.Equal(("Studio", "Studio"), (stored, setting.Draft));
        Assert.True(setting.IsSaved);
    }

    [Fact]
    public async Task ABackupDeletionNeedsTheUserToUnderstandItFirst()
    {
        using var deletion = new DeleteBackupViewModel(await new AppWorld().SignedInAsync(), new FakeFiles());

        var before = deletion.CanUsePrimary;
        deletion.Understood = true;

        Assert.Equal((false, true), (before, deletion.CanUsePrimary));
        Assert.Equal(Text.SettingsDeleteBackupDialogTitle, deletion.Title);
        Assert.IsType<BackupDeletionState.Idle>(deletion.Model.BackupDeletion);
    }

    [Fact]
    public async Task DeletingOneOfTwoBackupsFinishesTheDialogInsteadOfAskingAgain()
    {
        var model = await new AppWorld(s3: EngineFixture.S3Storage, both: true).SignedInAsync();
        using var deletion = new DeleteBackupViewModel(model, new FakeFiles(), BackupDestination.S3);
        deletion.Understood = true;

        await deletion.PrimaryCommand.ExecuteAsync(null);
        for (var attempt = 0; attempt < 200 && !deletion.IsFinished; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.True(deletion.IsFinished);
        Assert.False(deletion.IsIntroducing);
        Assert.IsType<BackupDeletionState.Deleted>(model.BackupDeletion);
        Assert.Equal([BackupDestination.Futo], model.Destinations);
    }

    [Fact]
    public async Task APcStillLinkedAfterDeletingFutoFinishesWithoutClearingTheRetainedS3Backup()
    {
        var world = new AppWorld(s3: EngineFixture.S3Storage, both: true);
        var model = await world.SignedInAsync();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.DeleteConnection = _ => Task.FromException(new HttpRequestException("offline"));
        using var deletion = new DeleteBackupViewModel(model, new FakeFiles());
        deletion.Understood = true;

        await deletion.PrimaryCommand.ExecuteAsync(null);
        for (var attempt = 0; attempt < 200 && model.BackupDeletion is not BackupDeletionState.PcStillLinked; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.IsType<BackupDeletionState.PcStillLinked>(model.BackupDeletion);
        Assert.Equal(Text.SettingsDeleteBackupFinishWithoutRemoving, deletion.PrimaryText);
        Assert.Equal(Text.SettingsDeleteBackupStillLinkedRetains, deletion.Message);
        Assert.Equal(Text.SettingsDeleteBackupDeleteThemRetains, deletion.OtherBackupsAdvice);

        await deletion.PrimaryCommand.ExecuteAsync(null);

        Assert.True(deletion.IsFinished);
        Assert.Equal([BackupDestination.S3], model.Destinations);
        Assert.Equal(EngineFixture.MasterKey, world.Account.Secrets.Get(SecretKey.MasterKey));
        Assert.True(File.Exists(world.ConfigFile));
    }

    [Fact]
    public async Task APcStillLinkedWithNothingElseToKeepClearsLocalDataAnyway()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        world.Account.Repositories = () => Task.FromResult<IReadOnlyList<RemoteRepository>>([]);
        world.Account.DeleteConnection = _ => Task.FromException(new HttpRequestException("offline"));
        using var deletion = new DeleteBackupViewModel(model, new FakeFiles());
        deletion.Understood = true;

        await deletion.PrimaryCommand.ExecuteAsync(null);
        for (var attempt = 0; attempt < 200 && model.BackupDeletion is not BackupDeletionState.PcStillLinked; attempt++)
        {
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }

        Assert.IsType<BackupDeletionState.PcStillLinked>(model.BackupDeletion);
        Assert.Equal(Text.SettingsDeleteBackupClearAnyway, deletion.PrimaryText);
        Assert.Equal(Text.SettingsDeleteBackupStillLinked, deletion.Message);
        Assert.Equal(Text.SettingsDeleteBackupDeleteThem, deletion.OtherBackupsAdvice);
        var finished = false;
        deletion.PropertyChanged += (_, args) => finished |= args.PropertyName == nameof(DeleteBackupViewModel.IsFinished) && deletion.IsFinished;

        await deletion.PrimaryCommand.ExecuteAsync(null);

        Assert.True(finished);
        Assert.Null(world.Account.Secrets.Get(SecretKey.AccessToken));
        Assert.Null(world.Account.Secrets.Get(SecretKey.MasterKey));
        Assert.False(model.SignedIn);
        Assert.Null(model.Config.RepositoryId);
    }

    [Fact]
    public async Task ASettingsFileThatCouldNotBeReadCanBeDismissed()
    {
        var model = await new AppWorld().SignedInAsync();
        model.ConfigLoadFailure = "Could not read the settings file.";
        using var failure = new StartupFailureViewModel(model);
        Assert.True(failure.CanDismiss);

        failure.DismissCommand.Execute(null);

        Assert.Null(model.ConfigLoadFailure);
        Assert.False(failure.CanDismiss);
    }

    [Fact]
    public async Task UnlinkingShowsTheKeyOnRequestAndWaitsForConfirmation()
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        var unlink = new UnlinkViewModel(model);
        Assert.True(unlink.IsKeyHidden);
        Assert.False(unlink.UnlinkCommand.CanExecute(null));

        await unlink.RevealKeyCommand.ExecuteAsync(null);
        unlink.Confirmed = true;

        Assert.Equal(EngineFixture.MasterKey, unlink.RevealedKey);
        Assert.True(unlink.IsKeyRevealed);
        Assert.True(unlink.CanUnlink);
        Assert.True(unlink.UnlinkCommand.CanExecute(null));
    }

    [Fact]
    public async Task AKeyTheOwnerDeclinesToShowStaysHidden()
    {
        var world = new AppWorld();
        world.Platform.Owner = OwnerCheck.Declined;
        var unlink = new UnlinkViewModel(await world.SignedInAsync());

        await unlink.RevealKeyCommand.ExecuteAsync(null);

        Assert.Null(unlink.RevealedKey);
        Assert.True(unlink.IsKeyHidden);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task ARecoveryKeyReadCannotRevealTheKeyAfterHidingOrSigningOut(bool unlinking, bool signingOut)
    {
        var world = new AppWorld();
        var model = await world.SignedInAsync();
        using var settings = new SettingsViewModel(model, new FakeUpdater(), new FakeDialogs(), new FakeFiles());
        var unlink = new UnlinkViewModel(model);
        var owner = new TaskCompletionSource<OwnerCheck>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Platform.OwnerReply = () => owner.Task;
        var reading = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var release = new ManualResetEventSlim();
        var timeout = TimeSpan.FromSeconds(10);
        var cancellation = TestContext.Current.CancellationToken;
        world.Engine.BeforeStoredKeyRead = () =>
        {
            reading.TrySetResult();
            if (!release.Wait(timeout, cancellation)) throw new TimeoutException();
        };

        var revealing = unlinking ? unlink.RevealKeyCommand.ExecuteAsync(null) : settings.RevealRecoveryKeyCommand.ExecuteAsync(null);
        try
        {
            if (unlinking) unlink.HideRecoveryKeyOnDeactivate();
            else settings.HideRecoveryKeyOnDeactivate();
            owner.SetResult(OwnerCheck.Confirmed);
            await reading.Task.WaitAsync(timeout, cancellation);
            if (signingOut) model.Logout();
            else if (unlinking) unlink.HideRecoveryKey();
            else settings.HideRecoveryKey();
        }
        finally
        {
            release.Set();
            await revealing.WaitAsync(timeout, cancellation);
        }

        Assert.Null(unlinking ? unlink.RevealedKey : settings.RevealedKey);
        Assert.Equal(1, world.Platform.OwnerChecks);
    }

    [Fact]
    public async Task UnlinkingResetsThisPcAndThenFinishes()
    {
        var world = new AppWorld();
        var signedOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () => signedOut.Task;
        var model = await world.SignedInAsync();
        var unlink = new UnlinkViewModel(model) { Confirmed = true };

        var unlinking = unlink.UnlinkCommand.ExecuteAsync(null);

        Assert.True(unlink.IsUnlinking);
        Assert.False(unlink.IsAsking);
        Assert.False(unlink.CanUnlink);
        Assert.False(unlink.IsFinished);
        signedOut.SetResult();
        await unlinking;
        Assert.True(unlink.IsFinished);
        Assert.False(model.SignedIn);
    }

    private static RecoveryKeyCardViewModel Card(FakeFiles clipboard, FakePickers pickers, FakeKeyFiles files, FakeKeyPrinter printer) =>
        new(clipboard, pickers, files, printer) { Key = EngineFixture.MasterKey };

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void CopyingTheRecoveryKeyKeepsItOutOfClipboardHistory(bool copies)
    {
        var clipboard = new FakeFiles { Copies = copies };
        var card = Card(clipboard, new FakePickers(), new FakeKeyFiles(), new FakeKeyPrinter());

        card.CopyCommand.Execute(null);

        Assert.Equal([$"copy secret {EngineFixture.MasterKey}"], clipboard.Calls);
        Assert.Equal(copies, card.IsCopied);
        Assert.Equal(copies ? Text.CommonCopied : Text.CommonCopyFailed, card.CopyLabel);
    }

    [Fact]
    public async Task SavingTheRecoveryKeyWritesTheKeyFileWhereTheUserChose()
    {
        var pickers = new FakePickers();
        var files = new FakeKeyFiles();
        var card = Card(new FakeFiles(), pickers, files, new FakeKeyPrinter());
        pickers.Results.Enqueue(null);
        pickers.Results.Enqueue("/home/test/key.txt");

        await card.SaveCommand.ExecuteAsync(null);
        Assert.False(card.IsSaved);
        await card.SaveCommand.ExecuteAsync(null);

        Assert.Equal([$"save {Text.KeyFileName} .txt", $"save {Text.KeyFileName} .txt"], pickers.Requests);
        Assert.Equal(card.FileText, files.Written["/home/test/key.txt"]);
        Assert.Contains(string.Join(" ", RepositoryKeys.DisplayLines(EngineFixture.MasterKey)), card.FileText, StringComparison.Ordinal);
        Assert.True(card.IsSaved);
        Assert.Equal(Text.CommonSaved, card.SaveLabel);
        Assert.False(card.HasNote);
    }

    [Fact]
    public async Task AKeyFileThatCannotBeWrittenSaysSo()
    {
        var pickers = new FakePickers();
        var card = Card(new FakeFiles(), pickers, new FakeKeyFiles { Fails = true }, new FakeKeyPrinter());
        pickers.Results.Enqueue("/home/test/key.txt");

        await card.SaveCommand.ExecuteAsync(null);

        Assert.False(card.IsSaved);
        Assert.Equal(Text.KeyCouldNotSave, card.Note);
        Assert.True(card.HasNote);
    }

    [Theory]
    [InlineData(true, false, "")]
    [InlineData(false, false, "could not print")]
    [InlineData(true, true, "could not print")]
    public async Task PrintingTheRecoveryKeySaysWhenItFails(bool prints, bool throws, string note)
    {
        var printer = new FakeKeyPrinter { Prints = prints, Throws = throws };
        var card = Card(new FakeFiles(), new FakePickers(), new FakeKeyFiles(), printer);

        await card.PrintCommand.ExecuteAsync(null);

        Assert.Equal(note.Length > 0 ? Text.KeyCouldNotPrint : string.Empty, card.Note);
        if (!throws)
        {
            var printed = Assert.Single(printer.Printed);
            Assert.Equal((Text.KeyFileTitle, Text.KeyKeepItSafe), (printed.Title, printed.Footer));
            Assert.Equal(RepositoryKeys.DisplayLines(EngineFixture.MasterKey), printed.Lines);
        }
    }

    [Fact]
    public async Task ANewRecoveryKeyClearsWhatTheCardSaidAboutTheOldOne()
    {
        var clipboard = new FakeFiles();
        var pickers = new FakePickers();
        var card = Card(clipboard, pickers, new FakeKeyFiles(), new FakeKeyPrinter { Prints = false });
        pickers.Results.Enqueue("/home/test/key.txt");
        card.CopyCommand.Execute(null);
        await card.SaveCommand.ExecuteAsync(null);
        await card.PrintCommand.ExecuteAsync(null);

        card.Key = RepositoryKeys.GenerateMasterKey();

        Assert.False(card.IsCopied);
        Assert.Equal(Text.CommonCopy, card.CopyLabel);
        Assert.False(card.IsSaved);
        Assert.Equal(Text.CommonSaveToFile, card.SaveLabel);
        Assert.False(card.HasNote);
        Assert.Equal(string.Join("\n", RepositoryKeys.DisplayLines(card.Key)), card.KeyLines);
    }

    private sealed class FailingPickers : IPickers
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => throw new InvalidOperationException();

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => throw new InvalidOperationException();

        public Task<string?> PickFileAsync() => throw new InvalidOperationException();

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Task.FromException<string?>(new InvalidOperationException("no portal"));
    }

    [Fact]
    public async Task ASavePickerThatFailsSaysTheKeyWasNotSaved()
    {
        var card = new RecoveryKeyCardViewModel(new FakeFiles(), new FailingPickers(), new FakeKeyFiles(), new FakeKeyPrinter()) { Key = EngineFixture.MasterKey };

        await card.SaveCommand.ExecuteAsync(null);

        Assert.False(card.IsSaved);
        Assert.Equal(Text.KeyCouldNotSave, card.Note);
    }

    [Fact]
    public async Task ASaveThatFinishesAfterTheKeyChangedDoesNotClaimTheNewKeyWasSaved()
    {
        var pickers = new FakePickers();
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var files = new FakeKeyFiles { Gate = gate.Task };
        var card = Card(new FakeFiles(), pickers, files, new FakeKeyPrinter());
        pickers.Results.Enqueue("/home/test/key.txt");

        var saving = card.SaveCommand.ExecuteAsync(null);
        card.Key = RepositoryKeys.GenerateMasterKey();
        gate.SetResult();
        await saving;

        Assert.False(card.IsSaved);
        Assert.Equal(Text.CommonSaveToFile, card.SaveLabel);
    }

    [Fact]
    public async Task UnlinkingWhileThisPcIsAlreadyBeingResetGoesBackToAsking()
    {
        var world = new AppWorld();
        var signedOut = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Account.Logout = () => signedOut.Task;
        var model = await world.SignedInAsync();
        var resetting = model.ResetThisPcAsync();
        var unlink = new UnlinkViewModel(model) { Confirmed = true };

        await unlink.UnlinkCommand.ExecuteAsync(null);

        Assert.False(unlink.IsFinished);
        Assert.True(unlink.IsAsking);
        signedOut.SetResult();
        Assert.True(await resetting);
    }

    [Fact]
    public void ACardWithoutAKeyOffersNothingToCopySaveOrPrint()
    {
        var card = new RecoveryKeyCardViewModel(new FakeFiles(), new FakePickers(), new FakeKeyFiles(), new FakeKeyPrinter());

        Assert.False(card.HasKey);
        Assert.False(card.CopyCommand.CanExecute(null));
        Assert.False(card.SaveCommand.CanExecute(null));
        Assert.False(card.PrintCommand.CanExecute(null));

        card.Key = EngineFixture.MasterKey;

        Assert.True(card.SaveCommand.CanExecute(null));
    }

    [Fact]
    public async Task AKeyReplacedWhileTheSavePickerIsOpenIsNotWritten()
    {
        var files = new FakeKeyFiles();
        var picking = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var card = new RecoveryKeyCardViewModel(new FakeFiles(), new SlowPickers(picking.Task), files, new FakeKeyPrinter()) { Key = EngineFixture.MasterKey };

        var saving = card.SaveCommand.ExecuteAsync(null);
        card.Key = RepositoryKeys.GenerateMasterKey();
        picking.SetResult("/home/test/key.txt");
        await saving;

        Assert.Empty(files.Written);
        Assert.False(card.IsSaved);
    }

    private sealed class SlowPickers(Task<string?> picked) : IPickers
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => throw new NotSupportedException();

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => throw new NotSupportedException();

        public Task<string?> PickFileAsync() => throw new NotSupportedException();

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => picked;
    }

    [Fact]
    public async Task UnlinkingWaitsUntilTheKeyBeingShownHasBeenRead()
    {
        var world = new AppWorld();
        var owner = new TaskCompletionSource<OwnerCheck>(TaskCreationOptions.RunContinuationsAsynchronously);
        world.Platform.OwnerReply = () => owner.Task;
        var unlink = new UnlinkViewModel(await world.SignedInAsync()) { Confirmed = true };

        var revealing = unlink.RevealKeyCommand.ExecuteAsync(null);

        Assert.False(unlink.CanUnlink);
        Assert.False(unlink.UnlinkCommand.CanExecute(null));
        owner.SetResult(OwnerCheck.Confirmed);
        await revealing;
        Assert.True(unlink.UnlinkCommand.CanExecute(null));
    }
}
