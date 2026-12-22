using System.ComponentModel;
using System.Globalization;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class SettingsPageTests : IAsyncDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-settings-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");
    private readonly Confirmations dialogs = new();

    public SettingsPageTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        foreach (var folder in Directory.EnumerateDirectories(directory, "*", SearchOption.AllDirectories))
        {
            File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        Directory.Delete(directory, true);
    }

    [Fact]
    public async Task TheDiagnosticReportRowHasNamedCopyAndSaveActions()
    {
        var path = Path.Combine(directory, "report.txt");
        var export = new ReportExports { SelectedFile = path };
        var actions = DiagnosticsGroup.ReportButtons(export.ViewModel());

        Assert.Equal([Text.SettingsDiagnosticReportCopyAccessible, Text.SettingsDiagnosticReportSaveAccessible],
            actions.Select(action => action.AccessibleName));
        Assert.Equal([Text.SettingsDiagnosticReportCopy, Text.SettingsDiagnosticReportSave], actions.Select(action => action.Label));

        await actions[0].Command.ExecuteAsync(null);
        await actions[1].Command.ExecuteAsync(null);

        Assert.Equal(ReportExports.Report, export.Copied);
        Assert.Equal(ReportExports.Report, await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task EnterAndLeavingTheEntryCommitAnEditOnce()
    {
        var written = new List<string>();
        var stored = "first";
        var setting = new TextSetting(() => stored, text =>
        {
            written.Add(text);
            stored = text;
            return Task.FromResult<string?>(null);
        });

        setting.Draft = "second";
        await SettingsDrafts.CommitAsync(setting);
        await SettingsDrafts.CommitAsync(setting);
        setting.Draft = "third";
        await SettingsDrafts.CommitAsync(setting);

        Assert.Equal(["second", "third"], written);
        Assert.True(setting.IsSaved);
    }

    [Fact]
    public async Task LeavingThePageCommitsEveryDraftAndHidesTheRecoveryKey()
    {
        var written = new List<string>();
        TextSetting Setting(string initial) => new(() => initial, text =>
        {
            written.Add(text);
            return Task.FromResult<string?>(null);
        });
        var name = Setting("laptop");
        var limit = Setting(string.Empty);
        var hidden = 0;
        var drafts = new SettingsDrafts([name, limit], () => hidden++);

        name.Draft = "desk";
        limit.Draft = "700";
        await drafts.LeaveAsync();

        Assert.Equal(["desk", "700"], written);
        Assert.Equal(1, hidden);
    }

    [Fact]
    public async Task ARecoveryKeyRevealedWhileThePageIsNotOnScreenIsHiddenAgain()
    {
        var hidden = 0;
        var drafts = new SettingsDrafts([], () => hidden++);

        drafts.Shown();
        drafts.RevealedKeyChanged(true, visible: true);
        Assert.Equal(0, hidden);
        drafts.RevealedKeyChanged(true, visible: false);
        Assert.Equal(1, hidden);

        await drafts.LeaveAsync();
        Assert.Equal(2, hidden);
        drafts.RevealedKeyChanged(false, visible: true);
        Assert.Equal(2, hidden);
        drafts.RevealedKeyChanged(true, visible: true);
        Assert.Equal(3, hidden);

        drafts.Shown();
        drafts.RevealedKeyChanged(true, visible: true);
        Assert.Equal(3, hidden);
    }

    [Fact]
    public async Task QuittingWaitsForARenameTheServerHasNotConfirmedYet()
    {
        var steps = new List<string>();
        var reply = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var stored = "laptop";
        var name = new TextSetting(() => stored, async text =>
        {
            steps.Add("rename sent");
            var error = await reply.Task;
            stored = text;
            steps.Add("rename confirmed");
            return error;
        });
        var drafts = new SettingsDrafts([name], () => { });

        name.Draft = "desk";
        var quitting = LinuxApp.ShutDownAfterSavingAsync(drafts.LeaveAsync(), () =>
        {
            steps.Add("unsaved checked");
            return drafts.Unsaved();
        }, () =>
        {
            steps.Add("shut down");
            return Task.CompletedTask;
        }, LinuxApp.DraftSaveLimit);
        await Task.Delay(100, TestContext.Current.CancellationToken);
        Assert.Equal(["rename sent"], steps);
        reply.SetResult(null);
        await quitting;

        Assert.Equal(["rename sent", "rename confirmed", "unsaved checked", "shut down"], steps);
        Assert.Equal("desk", stored);
    }

    [Fact]
    public async Task QuittingGivesUpOnARenameTheServerNeverAnswers()
    {
        var name = new TextSetting(() => "laptop", _ => new TaskCompletionSource<string?>().Task);
        var drafts = new SettingsDrafts([name], () => { });
        var shutDown = 0;

        name.Draft = "desk";
        await LinuxApp.ShutDownAfterSavingAsync(drafts.LeaveAsync(), drafts.Unsaved, () =>
        {
            shutDown++;
            return Task.CompletedTask;
        }, TimeSpan.FromMilliseconds(50));

        Assert.Equal(1, shutDown);
    }

    [Fact]
    public async Task AnInvalidLimitAndRetentionRulesNotYetAppliedAreUnsavedUntilFixedOrReset()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        var drafts = SettingsDrafts.For(settings);
        settings.RetentionIndex = RetentionPresets.All.Length;
        var within = settings.Retention.Fields.Single(field => field.Field == RetentionField.Within);

        settings.Limit.Draft = "lots";
        within.Draft = "90d";
        await drafts.LeaveAsync();

        Assert.Equal(["upload limit", "retention rules"], drafts.Unsaved());

        settings.Limit.Draft = "700";
        settings.Retention.ResetCommand.Execute(null);
        await drafts.LeaveAsync();

        Assert.Empty(drafts.Unsaved());
        Assert.Equal(UploadLimit.BytesPerSecond("700"), settings.Model.Config.Throttle.BytesPerSec);

        within.Draft = "90d";
        settings.RetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPresets.Standard);

        Assert.Empty(drafts.Unsaved());

        settings.Name.Draft = "desk";
        settings.QuietStart = settings.QuietEnd;

        Assert.Equal(["backup name", "quiet hours"], drafts.Unsaved());
    }

    [Fact]
    public async Task QuittingWaitsForAnInFlightCustomRetentionApply()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        await settings.Model.SetRetentionAsync(RetentionPreset.Never.Retention());
        settings.RetentionIndex = RetentionPresets.All.Length;
        settings.Retention.Fields.Single(field => field.Field == RetentionField.Within).Draft = "90d";
        var drafts = SettingsDrafts.For(settings);
        var apply = settings.Retention.ApplyCommand.ExecuteAsync(null);
        var saving = drafts.CommitAllAsync();
        var quitting = LinuxApp.MayQuitAsync(saving, drafts.Unsaved, () => Task.FromResult(false), LinuxApp.DraftSaveLimit);

        try
        {
            Assert.Single(dialogs.Requests);
            Assert.False(apply.IsCompleted);
            Assert.False(saving.IsCompleted);
            Assert.False(quitting.IsCompleted);
        }
        finally
        {
            dialogs.Answer(true);
            await apply.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        }

        Assert.True(await quitting);
        Assert.True(settings.Retention.IsSaved);
        Assert.Empty(drafts.Unsaved());
    }

    [Fact]
    public async Task RetentionRulesThatWriteOnceLocksAreStillUnsavedUntilReset()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        var drafts = SettingsDrafts.For(settings);
        settings.RetentionIndex = RetentionPresets.All.Length;
        settings.Retention.Fields.Single(field => field.Field == RetentionField.Within).Draft = "90d";
        Assert.Equal(["retention rules"], drafts.Unsaved());

        settings.Model.UpdateConfig(config => config with { WriteOnce = true });

        Assert.True(settings.Retention.IsDirty);
        Assert.Equal(["retention rules"], drafts.Unsaved());

        settings.Retention.ResetCommand.Execute(null);

        Assert.Empty(drafts.Unsaved());
    }

    [Fact]
    public async Task RetentionRulesThatMatchTheSavedOnesAreNotAskedAboutAtQuitEvenWithAnError()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        await settings.Model.SetRetentionAsync(RetentionPreset.Never.Retention());
        var drafts = SettingsDrafts.For(settings);
        settings.RetentionIndex = RetentionPresets.All.Length;

        await settings.Retention.ApplyCommand.ExecuteAsync(null);

        Assert.True(settings.Retention.HasError);
        Assert.False(settings.Retention.ResetCommand.CanExecute(null));
        Assert.Empty(drafts.Unsaved());
    }

    [Fact]
    public async Task AnUploadLimitThatCouldNotBeWrittenIsUnsavedAndIsWrittenWhenThePageIsLeftAgain()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        var drafts = SettingsDrafts.For(settings);
        await settings.Model.FlushConfigAsync();
        var blocker = Directory.CreateDirectory(Path.Combine(MockServices.Folder, "config.json.tmp"));

        settings.Limit.Draft = "700";
        await drafts.LeaveAsync();

        Assert.False(settings.Limit.IsSaved);
        Assert.Equal(settings.Model.LastError, settings.Limit.Error);
        Assert.Equal(["upload limit"], drafts.Unsaved());

        blocker.Delete();
        await drafts.LeaveAsync();

        Assert.True(settings.Limit.IsSaved);
        Assert.Empty(drafts.Unsaved());
    }

    [Fact]
    public async Task CommittingTheDraftsBeforeQuittingKeepsTheShownPageAndItsRecoveryKey()
    {
        var written = new List<string>();
        var limit = new TextSetting(() => string.Empty, text =>
        {
            written.Add(text);
            return Task.FromResult<string?>(null);
        });
        var hidden = 0;
        var drafts = new SettingsDrafts([limit], () => hidden++);
        drafts.Shown();

        limit.Draft = "700";
        await drafts.CommitAllAsync();
        drafts.RevealedKeyChanged(true, visible: true);

        Assert.Equal(["700"], written);
        Assert.Equal(0, hidden);
    }

    [Fact]
    public async Task QuittingAsksOnlyWhenASettingIsUnsavedAfterTheDraftsWereCommitted()
    {
        var steps = new List<string>();
        var saving = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        IReadOnlyList<string> unsaved = ["upload limit"];
        var answer = false;
        Task<bool> Ask()
        {
            steps.Add("asked");
            return Task.FromResult(answer);
        }

        IReadOnlyList<string> Unsaved()
        {
            steps.Add("checked");
            return unsaved;
        }

        var deciding = LinuxApp.MayQuitAsync(saving.Task, Unsaved, Ask, LinuxApp.DraftSaveLimit);
        await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.Empty(steps);
        saving.SetResult();

        Assert.False(await deciding);
        Assert.Equal(["checked", "asked"], steps);

        answer = true;
        Assert.True(await LinuxApp.MayQuitAsync(Task.CompletedTask, Unsaved, Ask, LinuxApp.DraftSaveLimit));

        steps.Clear();
        unsaved = [];
        Assert.True(await LinuxApp.MayQuitAsync(new TaskCompletionSource().Task, Unsaved, Ask, TimeSpan.FromMilliseconds(50)));
        Assert.Equal(["checked"], steps);
    }

    [Fact]
    public void QuittingNamesTheSettingsItCouldNotSaveInTheLog()
    {
        Assert.Equal("quitting without saving the upload limit, retention rules", LinuxApp.UnsavedWarning(["upload limit", "retention rules"]));
        Assert.Null(LinuxApp.UnsavedWarning([]));
    }

    [Fact]
    public void PickingTheStoredQuietHoursStartAgainClearsARejectedTime()
    {
        var start = new TimeSpan(22, 0, 0);
        var end = new TimeSpan(6, 0, 0);
        string? error = null;
        var sets = 0;
        void Set(TimeSpan value)
        {
            sets++;
            error = value == end ? Text.SettingsQuietHoursSame : null;
            if (error is null)
            {
                start = value;
            }
        }

        var draft = new TimeDraft(() => start, Set, () => error is not null);

        draft.Open(twelve: false);
        draft.SetHour(6);
        draft.Close();
        Assert.Equal(end, draft.Shown);
        Assert.NotNull(error);

        draft.Open(twelve: false);
        Assert.True(draft.Close());
        Assert.Equal(new TimeSpan(22, 0, 0), draft.Shown);
        Assert.Null(error);
        Assert.Equal(2, sets);

        var unchanged = 0;
        var plain = new TimeDraft(() => start, _ => unchanged++);
        plain.Open(twelve: false);
        Assert.False(plain.Close());
        Assert.Equal(0, unchanged);
    }

    [Fact]
    public async Task AQuietHoursTimeThatCouldNotBeWrittenStaysShownBesideTheError()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        var (draft, stored, attempted) = await QuietStartDraftAsync(settings);
        Directory.CreateDirectory(Path.Combine(MockServices.Folder, "config.json.tmp"));

        draft.Open(twelve: false);
        draft.SetHour(attempted.Hours);
        draft.Close();
        await settings.WaitForQuietHoursAsync();

        Assert.True(settings.HasQuietError);
        Assert.Equal(stored, settings.QuietStart);
        Assert.Equal(attempted, draft.Shown);
    }

    [Fact]
    public async Task AQuietHoursTimeWrittenInTheBackgroundLeavesNothingAttempted()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        var (draft, _, attempted) = await QuietStartDraftAsync(settings);

        draft.Open(twelve: false);
        draft.SetHour(attempted.Hours);
        draft.Close();
        await settings.WaitForQuietHoursAsync();

        Assert.False(settings.HasQuietError);
        Assert.Equal(attempted, settings.QuietStart);
        draft.Open(twelve: false);
        Assert.False(draft.Close());
    }

    // Quiet hours show once an upload limit is set, and that first model change also primes the derived values
    private static async Task<(TimeDraft Draft, TimeSpan Stored, TimeSpan Attempted)> QuietStartDraftAsync(SettingsViewModel settings)
    {
        await settings.Model.SetThrottleAsync(throttle => throttle with { BytesPerSec = UploadLimit.BytesPerSecond("700") });
        await settings.Model.FlushConfigAsync();
        var draft = new TimeDraft(() => settings.QuietStart, value => settings.QuietStart = value, () => settings.HasQuietError, settings.WaitForQuietHoursAsync);
        settings.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(SettingsViewModel.QuietStart)) draft.StoredChanged();
            if (args.PropertyName == nameof(SettingsViewModel.HasQuietError)) draft.FailureChanged();
        };
        var stored = settings.QuietStart;
        return (draft, stored, new TimeSpan((stored.Hours + 1) % 24, stored.Minutes, 0));
    }

    [Fact]
    public void ABrowserThatDidNotOpenShowsAsAnErrorWithNoWaitingNotice()
    {
        Assert.Equal((Text.SettingsWriteOnceNotOpened, string.Empty), SnapshotsGroup.WriteOnceNotices(Text.SettingsWriteOnceNotOpened, Text.SettingsWriteOnceNotOpened));
        Assert.Equal((string.Empty, Text.SettingsWriteOnceWaiting), SnapshotsGroup.WriteOnceNotices(Text.SettingsWriteOnceWaiting, Text.SettingsWriteOnceNotOpened));
        Assert.Equal((string.Empty, string.Empty), SnapshotsGroup.WriteOnceNotices(string.Empty, null));
    }

    [Fact]
    public async Task LeavingTheSettingsPageAppliesTheUploadLimitAndTriesTheName()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));

        settings.Limit.Draft = "700";
        settings.Name.Draft = "desk";
        await SettingsDrafts.For(settings).LeaveAsync();

        Assert.Equal(UploadLimit.BytesPerSecond("700"), settings.Model.Config.Throttle.BytesPerSec);
        Assert.Equal("700", settings.Limit.Draft);
        Assert.Equal(Text.CommonNotSignedIn, settings.Name.Error);
    }

    [Fact]
    public async Task CancellingWriteOnceTurnsTheSwitchBackOff()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        using var bindings = new Bindings();
        var toggle = Bound(bindings, settings, nameof(SettingsViewModel.IsWriteOnce), () => settings.IsWriteOnce, value => settings.IsWriteOnce = value);

        toggle.Edit(true);
        var shownWhileAsking = toggle.Value;
        var settled = Raised(settings, nameof(SettingsViewModel.IsWriteOnce));
        dialogs.Answer(false);
        await settled;

        var request = Assert.Single(dialogs.Requests);
        Assert.Equal((Text.SettingsWriteOnceConfirmTitle, Text.SettingsWriteOnceTurnOn, ConfirmKind.Destructive), (request.Title, request.Confirm, request.Kind));
        Assert.False(shownWhileAsking);
        Assert.False(toggle.Value);
        Assert.False(settings.Model.Config.IsWriteOnce);
        Assert.Null(settings.WriteOnceError);
    }

    [Fact]
    public async Task CancellingAShorterRetentionPutsTheCurrentChoiceBack()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        await settings.Model.SetRetentionAsync(RetentionPreset.Never.Retention());
        using var bindings = new Bindings();
        var combo = Bound(bindings, settings, nameof(SettingsViewModel.RetentionIndex), () => settings.RetentionIndex, value => settings.RetentionIndex = value, reapplyAlways: true);
        var never = Array.IndexOf(RetentionPresets.All, RetentionPreset.Never);

        combo.Edit(Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15));
        var settled = Raised(settings, nameof(SettingsViewModel.RetentionIndex));
        dialogs.Answer(false);
        await settled;

        var request = Assert.Single(dialogs.Requests);
        Assert.Equal((Text.SettingsDeleteMoreTitle, ConfirmKind.Destructive), (request.Title, request.Kind));
        Assert.Equal(never, combo.Value);
        Assert.Equal(never, settings.RetentionIndex);
        Assert.Equal(RetentionPreset.Never.Retention(), settings.Model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task ConfirmingAShorterRetentionKeepsTheNewChoice()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        await settings.Model.SetRetentionAsync(RetentionPreset.Never.Retention());
        using var bindings = new Bindings();
        var combo = Bound(bindings, settings, nameof(SettingsViewModel.RetentionIndex), () => settings.RetentionIndex, value => settings.RetentionIndex = value, reapplyAlways: true);
        var shorter = Array.IndexOf(RetentionPresets.All, RetentionPreset.Days15);

        combo.Edit(shorter);
        var settled = Raised(settings, nameof(SettingsViewModel.RetentionIndex));
        var saved = Raised(settings.Model, nameof(AppModel.Status));
        dialogs.Answer(true);
        await Task.WhenAll(settled, saved);

        var store = new ConfigStore(Path.Combine(MockServices.Folder, "config.json"));
        Assert.Equal(shorter, combo.Value);
        Assert.Equal(RetentionPreset.Days15.Retention(), store.Load("test", directory, DesktopPlatform.Linux).SnapshotRetention);
    }

    [Fact]
    public async Task AConfirmedPresetIsAppliedWhenTheComboReportsTheChoiceItShowedWhileAsking()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        await settings.Model.SetRetentionAsync(RetentionPreset.Never.Retention());
        using var bindings = new Bindings();
        var combo = Bound(bindings, settings, nameof(SettingsViewModel.RetentionIndex), () => settings.RetentionIndex, value => settings.RetentionIndex = value, reapplyAlways: true);
        var latestTwo = Array.IndexOf(RetentionPresets.All, RetentionPreset.LatestTwo);
        combo.Edit(RetentionPresets.All.Length);

        combo.Edit(latestTwo);
        combo.Notify();
        var settled = Raised(settings, nameof(SettingsViewModel.RetentionIndex));
        dialogs.Answer(true);
        await settings.WaitForRetentionAsync();

        Assert.Equal(RetentionPreset.LatestTwo.Retention(), settings.Model.Config.SnapshotRetention);
        await settled;
        Assert.Single(dialogs.Requests);
        Assert.Equal(latestTwo, combo.Value);
        Assert.Equal(latestTwo, settings.RetentionIndex);
        Assert.False(settings.IsEditingCustomRetention);
    }

    [Fact]
    public async Task ChoosingNeverWhileEditingCustomRulesShowsNeverWhenTheComboReportsCustomAgain()
    {
        using var settings = await SettingsAsync(new StubPlatform(directory));
        using var bindings = new Bindings();
        var combo = Bound(bindings, settings, nameof(SettingsViewModel.RetentionIndex), () => settings.RetentionIndex, value => settings.RetentionIndex = value, reapplyAlways: true);
        var never = Array.IndexOf(RetentionPresets.All, RetentionPreset.Never);
        combo.Edit(RetentionPresets.All.Length);
        settings.Retention.Fields.Single(field => field.Field == RetentionField.Within).Draft = string.Empty;
        var settled = Raised(settings, nameof(SettingsViewModel.RetentionIndex));

        combo.Edit(never);
        combo.Notify();
        await settings.WaitForRetentionAsync();

        Assert.False(settings.IsEditingCustomRetention);
        await settled;
        Assert.Empty(dialogs.Requests);
        Assert.Equal(never, combo.Value);
        Assert.Equal(never, settings.RetentionIndex);
        Assert.Equal(SnapshotRetention.KeepAll, settings.Model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task AFailedAutostartWritePutsTheSwitchBackAndShowsTheError()
    {
        Assert.SkipWhen(Environment.UserName == "root", "root can write into a read-only directory");
        var autostart = Path.Combine(directory, "config", "autostart");
        Directory.CreateDirectory(autostart);
        File.SetUnixFileMode(autostart, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        var entry = new AutostartEntry(autostart, LinuxApp.Id, "/usr/bin/futo-backups");
        using var settings = await SettingsAsync(new AutostartPlatform(directory, entry));
        MockServices.Arm(MockServices.RealAutostart);
        using var bindings = new Bindings();
        var toggle = Bound(bindings, settings, nameof(SettingsViewModel.LaunchAtLogin), () => settings.LaunchAtLogin, value => settings.LaunchAtLogin = value);

        toggle.Edit(true);

        Assert.False(toggle.Value);
        Assert.False(settings.LaunchAtLogin);
        Assert.False(File.Exists(entry.FilePath));
        var prefix = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotChangeLaunchAtLogin, string.Empty);
        Assert.StartsWith(prefix, settings.Model.LastError, StringComparison.Ordinal);
        Assert.Contains(autostart, settings.Model.LastError, StringComparison.Ordinal);
    }

    [Fact]
    public void TheKeyringRowNamesTheSecretsFileUnderHome()
    {
        var home = Path.Combine(directory, "home");
        var hint = SecurityGroup.KeyringFileHint(XdgDirectories.FromEnvironment(name => name == "HOME" ? home : null).SecretsFile, home);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.SettingsKeyringFileHint, "~/.local/state/futo-backups/secrets.json"), hint);
        Assert.Equal("https://docs.futo.cloud/help/troubleshooting#keyring", SecurityGroup.KeyringHelp.AbsoluteUri);
    }

    [Fact]
    public void TheLoginItemsNoticeLinksToTheRestartTroubleshootingEntry() =>
        Assert.Equal("https://docs.futo.cloud/help/troubleshooting#backups-do-not-run-after-a-restart", GeneralGroup.LoginItemsHelp.AbsoluteUri);

    private static Task Raised(INotifyPropertyChanged source, string property)
    {
        var raised = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Changed(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName != property) return;
            source.PropertyChanged -= Changed;
            raised.TrySetResult();
        }

        source.PropertyChanged += Changed;
        return raised.Task.WaitAsync(TimeSpan.FromSeconds(10));
    }

    private static Toggle<T> Bound<T>(Bindings bindings, SettingsViewModel settings, string property, Func<T> get, Action<T> set, bool reapplyAlways = false)
    {
        var widget = new Toggle<T>(get());
        bindings.TwoWay(widget.Get, widget.Show, widget.OnEdited, settings, [property], get, set, reapplyAlways);
        return widget;
    }

    private async Task<SettingsViewModel> SettingsAsync(IPlatform platform)
    {
        var model = MockServices.Model(platform);
        models.Add(model);
        await model.StartAsync();
        var updater = new LinuxUpdater(model);
        return new SettingsViewModel(model, updater, dialogs, new NoBrowser());
    }

    private sealed class Toggle<T>(T initial)
    {
        private readonly List<Action> edited = [];

        public T Value { get; private set; } = initial;

        public T Get() => Value;

        public void Show(T value) => Value = value;

        public void OnEdited(Action handler) => edited.Add(handler);

        public void Edit(T value)
        {
            Value = value;
            Notify();
        }

        public void Notify()
        {
            foreach (var handler in edited)
            {
                handler();
            }
        }
    }

    private sealed record Confirmation(string Title, string Body, string Confirm, ConfirmKind Kind);

    private sealed class Confirmations : IDialogs
    {
        private readonly TaskCompletionSource<bool> answer = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public List<Confirmation> Requests { get; } = [];

        public void Answer(bool confirmed) => answer.TrySetResult(confirmed);

        public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal)
        {
            Requests.Add(new Confirmation(title, body, confirm, kind));
            return answer.Task;
        }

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

internal sealed class AutostartPlatform(string home, AutostartEntry autostart) : IPlatform
{
    public DesktopPlatform Desktop => DesktopPlatform.Linux;

    public string ComputerName => "this-computer";

    public string Home => home;

    public string AppVersion => "0.0.0";

    public bool AllowsServerSelection => false;

    public bool LaunchAtLogin
    {
        get => autostart.IsEnabled;
        set
        {
            if (value)
            {
                autostart.Enable(LinuxApp.BackgroundArgument);
            }
            else
            {
                autostart.Disable();
            }
        }
    }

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
