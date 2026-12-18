using System.Globalization;
using System.Windows.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver : IDisposable
{
    private const string MissingRepository = "mock-missing";

    private static readonly Dictionary<string, string> CronPresets = new() { ["never"] = "0 0 30 2 *", ["frequent"] = "*/10 * * * *" };

    private readonly AppServices services;
    private readonly MainWindow window;
    private readonly LinuxApp app;
    private readonly Bindings bindings = new();
    private WeakReference? openedExclusions;

    private MockDriver(Adw.Application application, MainWindow window, AppServices services, LinuxApp app)
    {
        this.services = services;
        this.window = window;
        this.app = app;
        UseMockPlatform();
        Add(application, "debug-goto", Goto);
        Add(application, "debug-flow", step => _ = Guard.Task(FlowAsync(step)));
        Add(application, "debug-dialog", Dialog);
        Add(application, "debug-state", State);
        Add(application, "debug-scroll", Scroll);
        Add(application, "debug-folders", Folders);
        Add(application, "debug-settings", Settings);
        Add(application, "debug-snapshots", DiskSnapshots);
    }

    public static MockDriver Register(Adw.Application application, MainWindow window, AppServices services, LinuxApp app) => new(application, window, services, app);

    public void Dispose() => bindings.Dispose();

    private void Add(Adw.Application application, string name, Action<string> run)
    {
        var action = Gio.SimpleAction.New(name, GLib.VariantType.New("s"));
        bindings.Activated(action, parameter => run(parameter?.GetString(out _) ?? string.Empty));
        application.AddAction(action);
    }

    private void Goto(string target)
    {
        if (target == "sidebar")
        {
            window.ShowSidebar();
            return;
        }

        window.RevealPage(target.Split(':')[0]);
    }

    private async Task FlowAsync(string step)
    {
        var flow = window.Flow;
        var (name, argument) = Split(step);
        switch (name)
        {
            case "consent":
                Execute(flow.ConsentContinueCommand);
                break;
            case "sign-in":
                Execute(flow.SignInCommand);
                break;
            case "saved":
                flow.Saved = true;
                Execute(flow.SaveContinueCommand);
                break;
            case "confirm":
                flow.ConfirmDraft = (await services.Model.ReadRecoveryKeyAsync()).Key ?? string.Empty;
                Execute(flow.ConfirmKeyCommand);
                break;
            case "mismatch":
                flow.ConfirmDraft = Mismatched((await services.Model.ReadRecoveryKeyAsync()).Key ?? string.Empty);
                Execute(flow.ConfirmKeyCommand);
                break;
            case "draft":
                flow.EntryDraft = argument;
                break;
            case "enter":
                Execute(flow.EnterKeyCommand);
                break;
            case "start-new":
                Execute(flow.StartNewCommand);
                break;
            case "cancel-login":
                Execute(flow.CancelLoginCommand);
                break;
            case "back-link" when FlowView.BackCommand(argument, flow) is { } back:
                Execute(back);
                break;
            case "bundle" when int.TryParse(argument, CultureInfo.InvariantCulture, out var bundle) && bundle >= 0 && bundle < flow.Bundles.Count:
                Execute(flow.ChooseBundleCommand, flow.Bundles[bundle]);
                break;
            case "server" when window.FlowView.WelcomePage.ServerEditor is { } server:
                server.Editor.Draft = argument;
                Execute(server.Editor.ApplyCommand);
                break;
            case "existing":
                Execute(flow.ExistingKeyCommand);
                break;
            case "choose" when int.TryParse(argument, CultureInfo.InvariantCulture, out var index) && index >= 0 && index < flow.Repositories.Count:
                Execute(flow.ChooseRepositoryCommand, flow.Repositories[index]);
                break;
            case "key":
                flow.EntryDraft = (await services.Model.ReadRecoveryKeyAsync()).Key ?? string.Empty;
                Execute(flow.EnterKeyCommand);
                break;
            case "folders":
                Execute(flow.FoldersContinueCommand);
                break;
            case "ready":
                Execute(flow.FinishNowCommand);
                break;
            case "retention" when int.TryParse(argument, CultureInfo.InvariantCulture, out var retention):
                flow.RetentionIndex = retention;
                break;
            case "finish-later":
                Execute(flow.FinishLaterCommand);
                break;
            case "s3":
                Execute(flow.ChooseS3Command);
                break;
            case "s3-fill":
                FillS3(flow.S3Form, argument);
                break;
            case "s3-primary":
                S3StorageForm.Run(flow.S3Form);
                break;
        }
    }

    private void Dialog(string name)
    {
        switch (name)
        {
            case "about":
                app.ShowAbout();
                break;
            case "about-legal":
                app.ShowAbout();
                if (services.Host.Window?.GetVisibleDialog() is Adw.AboutDialog about)
                {
                    ShowLegal(about);
                }

                break;
            case "shortcuts":
                app.ShowShortcuts();
                break;
            case "quit":
                app.RequestQuit();
                break;
            case "close":
                CloseDialogs();
                break;
            case "confirm-signout":
                Execute(services.Status.SignOutCommand);
                break;
            case "sign-in":
                Execute(services.Status.SignInCommand);
                break;
            case "enter-key":
                Execute(services.Status.EnterRecoveryKeyCommand);
                break;
            case "warnings" when services.Model.Config.LastRun?.Warnings is { } warnings:
                _ = Guard.Task(services.Dialogs.ShowWarningsAsync(warnings));
                break;
            case "exclusions":
                _ = Guard.Task(services.Dialogs.ShowExclusionsAsync());
                break;
            case "browse" when LatestSnapshot() is { } latest:
                Execute(window.ShownHistory!.History.BrowseCommand, latest);
                break;
            case "restore" when LatestSnapshot() is { } latest:
                Execute(window.ShownHistory!.History.RestoreCommand, latest);
                break;
            case "s3-storage":
                _ = Guard.Task(services.Dialogs.ShowS3StorageAsync());
                break;
            case "delete-s3":
                _ = Guard.Task(services.Dialogs.ShowDeleteBackupAsync(BackupDestination.S3));
                break;
            default:
                DestructiveDialog(name);
                break;
        }
    }

    private SnapshotItem? LatestSnapshot() => window.ShownHistory?.History.SnapshotDays is [{ Snapshots: [var latest, ..] }, ..] ? latest : null;

    private void State(string state)
    {
        var model = services.Model;
        var (name, argument) = Split(state);
        switch (name)
        {
            case "backing-up":
                model.BackUpNow();
                break;
            case "s3":
                _ = Guard.Task(UseS3Async(model, argument));
                break;
            case "restoring" when model.Snapshots.Count > 0:
                model.RestoreSnapshot(model.SnapshotSource, model.Snapshots[0], Path.Combine(Path.GetTempPath(), "FUTO Backups Mock", "Restored"));
                break;
            case "error":
                model.LastError = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotConnect, argument.Length == 0 ? model.Config.ServerDisplayName : argument);
                break;
            case "completion":
                var tint = Enum.TryParse<StatusTint>(argument, true, out var parsed) ? parsed : StatusTint.Success;
                model.Completion = tint switch
                {
                    StatusTint.Critical => new Completion(Text.StatusLastBackupFailed, Text.StatusCheckConnection, tint),
                    StatusTint.Caution => new Completion(Text.StatusBackedUpWithWarnings, Text.StatusCouldNotReadSome, tint),
                    _ => new Completion(Text.RunBackupComplete, Text.StatusNoChanges, tint),
                };
                break;
            case "toast":
                var toast = Toaster.Plain(Text.CommonCopied);
                toast.SetTimeout(10);
                Toaster.Add(window.Toasts, toast);
                break;
            case "startup-failure":
                model.ConfigLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotLoadSettings, Text.ErrorConfigFileEmpty);
                break;
            case "secrets-file":
                services.SecretStorage = SecretStorage.File;
                break;
            case "update-available":
                services.Updater.ReadyVersion = "0.2.0";
                break;
            case "update-none":
                services.Updater.ReadyVersion = null;
                break;
            case "busy":
                MockServices.Arm(MockServices.PreparationWaits);
                model.BackUpNow();
                break;
            case "schedule" when Enum.TryParse<ScheduleKind>(argument, true, out var kind):
                var schedule = model.Config.Schedule;
                model.SetSchedule(schedule with { Kind = kind, Cron = kind == ScheduleKind.Custom ? schedule.Cron ?? Schedule.ExampleCron : schedule.Cron });
                break;
            case "cron" when CronPresets.TryGetValue(argument, out var cron):
                model.SetSchedule(model.Config.Schedule with { Kind = ScheduleKind.Custom, Cron = cron });
                break;
            case "notify-hint":
                model.SetFailureNotifications(false);
                break;
            case "paused":
                model.SetSchedulePaused(true);
                break;
            case "last-run":
                AddRun(argument);
                break;
            case "missing-on-service":
                model.UpdateConfig(config => config with { RepositoryId = MissingRepository });
                _ = Guard.Task(model.RefreshStorageAsync());
                break;
            case "expire-session":
                File.WriteAllText(Path.Combine(MockServices.Folder, "expire"), string.Empty);
                _ = Guard.Task(model.RefreshSnapshotsAsync());
                break;
            case "schedule-report":
                File.AppendAllText(argument, string.Create(CultureInfo.InvariantCulture, $"{model.Config.Schedule.Kind} {model.Config.Schedule.Hour:00}:{model.Config.Schedule.Minute:00}\n"));
                break;
            case "updater":
                services.Updater.IsAvailable = true;
                break;
            case "sign-in-fails":
                MockServices.Arm(MockServices.SignInFails);
                break;
            case "setup-waits":
                MockServices.Arm(MockServices.SetupWaits);
                break;
            case "loses-key":
                MockServices.Arm(MockServices.LosesKey);
                break;
            case MockServices.ManySnapshots or MockServices.NoSnapshots or MockServices.SlowSnapshots or MockServices.SnapshotsFail or MockServices.ListingFails or MockServices.WriteOnceRepository or MockServices.CleanUpFails:
                MockServices.Arm(name);
                break;
            case "waiting":
                model.UpdateConfig(config => config with { ScheduleAnchor = DateTimeOffset.Now.AddDays(-2), LastRun = null });
                model.SetBackupConditions(new BackupConditions { UsbDevice = new UsbDevice(0x0BC2, 0x2344, "Backup Drive") });
                break;
            case "refresh":
                _ = Guard.Task(model.RefreshSnapshotsAsync());
                break;
            case "report-history":
                ReportHistory(argument);
                break;
            case "time-refresh":
                _ = Guard.Task(TimeRefreshAsync(argument));
                break;
            case "scroll-test":
                ScrollTest(argument);
                break;
            case "start":
                Execute(services.RetryStart);
                break;
            case "print-key":
                var key = window.FlowView.SaveCard.Key;
                _ = Guard.Task(services.KeyPrinter.ExportAsync(argument, Text.KeyFileTitle, RepositoryKeys.DisplayLines(key), Text.KeyKeepItSafe));
                break;
            case "report":
                Report(argument);
                break;
            case "support-mode":
                model.SetSupportMode(argument == "off" ? 0 : 3, argument == "share", false);
                break;
            case "text-report":
                ReportSecondaryText(argument);
                break;
            case "text-hidden":
                HideReportedText(argument == "yes");
                break;
            case "crash-signal":
                throw new InvalidOperationException("A mock failure in a signal handler");
            case "crash-command":
                Execute(new CommunityToolkit.Mvvm.Input.AsyncRelayCommand(async () =>
                {
                    await Task.Yield();
                    throw new InvalidOperationException("A mock failure in an async command");
                }));
                break;
            default:
                DestructiveState(name, argument);
                break;
        }
    }

    private void Scroll(string target)
    {
        if (services.Host.Window is not { } window) return;
        var root = (Gtk.Widget?)window.GetVisibleDialog() ?? window;
        if (target is "top" or "bottom")
        {
            if (Find<Gtk.ScrolledWindow>(root, scroller => scroller.GetMapped() && Scrolls(scroller.GetVadjustment())) is { } scroller)
            {
                var adjustment = scroller.GetVadjustment();
                adjustment.SetValue(target == "top" ? adjustment.GetLower() : adjustment.GetUpper() - adjustment.GetPageSize());
            }

            return;
        }

        Find<Gtk.Widget>(root, widget => widget.GetName() == target)?.GrabFocus();
    }

    private static bool Scrolls(Gtk.Adjustment adjustment) => adjustment.GetUpper() - adjustment.GetPageSize() > adjustment.GetLower();

    private void CloseDialogs()
    {
        services.Host.Window?.GetVisibleDialog()?.ForceClose();
        var toplevels = Gtk.Window.GetToplevels();
        var dialogs = new List<Gtk.Window>();
        for (uint index = 0; index < toplevels.GetNItems(); index++)
        {
            if (toplevels.GetObject(index) is Gtk.Window window && window != services.Host.Window && window.GetTransientFor() == services.Host.Window)
            {
                dialogs.Add(window);
            }
        }

        foreach (var dialog in dialogs)
        {
            dialog.Close();
        }
    }

    private static void ShowLegal(Adw.AboutDialog about)
    {
        if (FindAll<Adw.NavigationView>(about).FirstOrDefault(navigation => navigation.FindPage("legal") is not null) is { } legal)
        {
            legal.ActivateAction("navigation.push", GLib.Variant.NewString("legal"));
        }
    }

    private static IEnumerable<T> FindAll<T>(Gtk.Widget root)
        where T : Gtk.Widget
    {
        if (root is T found) yield return found;
        for (var child = root.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            foreach (var inner in FindAll<T>(child))
            {
                yield return inner;
            }
        }
    }

    private static T? Find<T>(Gtk.Widget root, Func<T, bool> match)
        where T : Gtk.Widget => FindAll<T>(root).FirstOrDefault(match);

    private static string Mismatched(string key) =>
        RepositoryKeys.NormalizedMasterKey(key) is { Length: > 0 } normalized ? (normalized[0] == '0' ? "1" : "0") + normalized[1..] : key;

    private void Report(string argument)
    {
        var (label, path) = Split(argument);
        var flow = window.Flow;
        var line = string.Join(
            ' ',
            label,
            $"stage={flow.Stage}",
            $"step={flow.Model.RecoveryKeyStep?.GetType().Name ?? "none"}",
            $"onboarding={flow.OnboardingIndex}",
            $"login={flow.Model.Login.GetType().Name}",
            $"stack={string.Join(',', window.FlowView.Stack)}",
            $"write-once={flow.Model.Config.IsWriteOnce}",
            $"retention-index={flow.RetentionIndex}",
            $"retention-combo={(services.Host.Window is { } shown && Find<Adw.ComboRow>(shown, row => row.GetName() == ReadyPage.RetentionRow) is { } combo ? $"{combo.GetSelected().ToString(CultureInfo.InvariantCulture)}/{combo.IsSensitive()}" : "none")}");
        File.AppendAllText(path, line + "\n");
    }

    private void AddRun(string argument)
    {
        var parts = argument.Split('-');
        if (!Enum.TryParse<BackupStatus>(parts[0], true, out var status)) return;
        var minutesAgo = parts.Length > 1 && int.TryParse(parts[1], CultureInfo.InvariantCulture, out var minutes) ? minutes : 0;
        var finished = DateTimeOffset.Now.AddMinutes(-minutesAgo);
        var started = finished.AddMinutes(-4);
        services.Model.UpdateConfig(config => config with
        {
            LastRun = new RunRecord { StartedAt = started, FinishedAt = finished, Status = status },
            Runs = RunHistory.Adding(config.Runs, new RunEntry(RunKind.Backup, status, started, finished)),
        });
    }

    private void ReportHistory(string path)
    {
        var shown = services.Host.Window;
        var history = window.ShownHistory;
        var rows = history?.SnapshotRows ?? [];
        var line = string.Join(
            ' ',
            $"page={window.CurrentPage}",
            $"dialog={shown?.GetVisibleDialog() is not null}",
            $"refresh-enabled={shown?.LookupAction("refresh")?.GetEnabled() == true}",
            $"find-enabled={shown?.LookupAction("find")?.GetEnabled() == true}",
            $"focus-search={shown?.GetFocus()?.GetAncestor(Gtk.SearchEntry.GetGType()) is not null}",
            $"search-has-focus={history?.SearchHasFocus == true}",
            $"window-active={shown?.GetIsActive() == true}",
            $"query={history?.RunQueryShown ?? string.Empty}",
            $"widths={history?.ContentWidths.Pinned ?? 0}/{history?.ContentWidths.Snapshots ?? 0}",
            $"load={services.Model.SnapshotsLoad}",
            $"model-can-restore={services.Model.CanRestore}",
            $"rows={rows.Count}",
            $"created={history?.RowsCreated ?? 0}",
            $"changed={history?.RowsChanged ?? 0}",
            $"restorable={rows.Count(row => row.Item?.CanRestore == true)}",
            $"restore-help={rows.Count(row => row.Item?.RestoreHelp is not null)}",
            $"refused={services.Status.HasRefusal}");
        File.AppendAllText(path, line + "\n");
    }

    private async Task TimeRefreshAsync(string path)
    {
        var watch = System.Diagnostics.Stopwatch.StartNew();
        await services.Model.RefreshSnapshotsAsync();
        var reconciled = watch.Elapsed.TotalMilliseconds;
        if (window.ShownHistory is not { } history) return;
        history.Root.AddTickCallback((_, _) =>
        {
            File.AppendAllText(path, string.Create(CultureInfo.InvariantCulture, $"refresh rows={history.SnapshotRows.Count} reconciled-ms={reconciled:F0} first-frame-ms={watch.Elapsed.TotalMilliseconds:F0}\n"));
            return false;
        });
    }

    private void ScrollTest(string path)
    {
        if (window.ShownHistory is not { } history) return;
        var adjustment = history.Scroller.GetVadjustment();
        adjustment.SetValue(adjustment.GetLower());
        var frames = new List<long>();
        history.Scroller.AddTickCallback((_, clock) =>
        {
            frames.Add(clock.GetFrameTime());
            var next = adjustment.GetValue() + 160;
            var end = adjustment.GetUpper() - adjustment.GetPageSize();
            if (frames.Count < 600 && adjustment.GetValue() < end)
            {
                adjustment.SetValue(Math.Min(next, end));
                return true;
            }

            var gaps = frames.Zip(frames.Skip(1), (before, after) => (after - before) / 1000.0).Order().ToList();
            var line = gaps.Count == 0
                ? "scroll frames=0"
                : string.Create(CultureInfo.InvariantCulture, $"scroll frames={frames.Count} scrolled-px={adjustment.GetValue():F0} of={end:F0} mean-ms={gaps.Average():F1} p95-ms={gaps[(int)(gaps.Count * 0.95)]:F1} max-ms={gaps[^1]:F1} over-50ms={gaps.Count(gap => gap > 50)}");
            File.AppendAllText(path, line + "\n");
            return false;
        });
    }

    private static (string Name, string Argument) Split(string value)
    {
        var colon = value.IndexOf(':', StringComparison.Ordinal);
        return colon < 0 ? (value, string.Empty) : (value[..colon], value[(colon + 1)..]);
    }

    private static void Execute(ICommand command, object? argument = null)
    {
        if (command.CanExecute(argument))
        {
            command.Execute(argument);
        }
    }
}
