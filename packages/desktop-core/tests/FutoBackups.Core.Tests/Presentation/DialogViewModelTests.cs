using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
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
            return Task.CompletedTask;
        });

        editor.Fields.Single(field => field.Field == RetentionField.Last).Draft = "lots";
        await editor.ApplyCommand.ExecuteAsync(null);

        Assert.True(editor.Fields.Single(field => field.Field == RetentionField.Last).HasError);
        Assert.Empty(requested);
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
}
