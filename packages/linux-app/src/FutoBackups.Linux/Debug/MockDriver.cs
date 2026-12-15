using System.Globalization;
using System.Windows.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver : IDisposable
{
    private const string MissingRepository = "mock-missing";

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
        Add(application, "debug-goto", Goto);
        Add(application, "debug-flow", Flow);
        Add(application, "debug-dialog", Dialog);
        Add(application, "debug-state", State);
        Add(application, "debug-scroll", Scroll);
        Add(application, "debug-folders", Folders);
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

    private void Flow(string step)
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
                flow.ConfirmDraft = services.Model.RecoveryKey() ?? string.Empty;
                Execute(flow.ConfirmKeyCommand);
                break;
            case "mismatch":
                flow.ConfirmDraft = Mismatched(services.Model.RecoveryKey() ?? string.Empty);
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
                flow.EntryDraft = services.Model.RecoveryKey() ?? string.Empty;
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
        }
    }

    private void State(string state)
    {
        var model = services.Model;
        var (name, argument) = Split(state);
        switch (name)
        {
            case "backing-up":
                model.BackUpNow();
                break;
            case "restoring" when model.Snapshots.Count > 0:
                model.RestoreSnapshot(model.Snapshots[0], Path.Combine(Path.GetTempPath(), "FUTO Backups Mock", "Restored"));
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
            case "notify-hint":
                model.SetFailureNotifications(false);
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
            case "crash-signal":
                throw new InvalidOperationException("A mock failure in a signal handler");
            case "crash-command":
                Execute(new CommunityToolkit.Mvvm.Input.AsyncRelayCommand(async () =>
                {
                    await Task.Yield();
                    throw new InvalidOperationException("A mock failure in an async command");
                }));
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
            $"stack={string.Join(',', window.FlowView.Stack)}");
        File.AppendAllText(path, line + "\n");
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
