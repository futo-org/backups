using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver
{
    private readonly MockOwnerHelper owner = new();
    private WeakReference? rememberedSettings;
    private string? rememberedKey;

    private void UseMockPlatform()
    {
        services.Platform.OwnerHelper = owner.ConfirmAsync;
        services.HelperVersion = owner.HelperVersion;
        services.Platform.Open = _ => Task.FromResult(true);
    }

    private void DestructiveState(string name, string argument)
    {
        switch (name)
        {
            case "owner":
                owner.Answer = argument;
                services.HelperVersion = owner.HelperVersion;
                break;
            case "browser":
                services.Platform.Open = _ => Task.FromResult(argument != "fails");
                break;
            case MockServices.KeyChangeWaits or MockServices.KeyChangeFails or MockServices.ResetLeavesSecrets or MockServices.UnlinkWaits or MockServices.DeleteSlow or MockServices.DeleteAlreadyGone
                or MockServices.DeleteKeepsConnection or MockServices.DeleteConnectionFails or MockServices.DeleteTimesOut or MockServices.DeleteSessionExpired:
                MockServices.Arm(name);
                break;
        }
    }

    private void DestructiveDialog(string command)
    {
        var (name, argument) = Split(command);
        var dialog = services.Host.Window?.GetVisibleDialog();
        switch (name)
        {
            case "close-attempt":
                dialog?.Close();
                break;
            case "press" when dialog is not null && Find<Gtk.Button>(dialog, button => button.GetMapped() && button.IsSensitive() && (button.GetName() == argument || button.GetLabel() == argument)) is { } pressed:
                pressed.Activate();
                break;
            case "check" when dialog is not null && Find<Gtk.CheckButton>(dialog, check => check.GetName() == argument) is { } check:
                check.SetActive(!check.GetActive());
                break;
            case "select" when dialog is not null && Split(argument) is var (choiceName, index) && Find<Gtk.DropDown>(dialog, choice => choice.GetName() == choiceName) is { } choice:
                choice.SetSelected(uint.Parse(index, CultureInfo.InvariantCulture));
                break;
            case "type-key" or "type-wrong-key" when dialog is not null && ShownKey(dialog) is { Length: > 0 } key && Find<Gtk.Entry>(dialog, entry => entry.GetName() == ChangeRecoveryKeyDialog.TypedEntry) is { } entry:
                entry.SetText(name == "type-key" ? key : Mismatched(key));
                break;
            case "remember":
                rememberedSettings = window.CreatedPage(MainWindow.Settings) is SettingsPage page ? new WeakReference(page.ViewModel) : null;
                rememberedKey = services.Model.RecoveryKey();
                break;
            case "report":
                ReportDestructive(dialog, argument);
                break;
        }
    }

    private static string? ShownKey(Gtk.Widget root) =>
        FindAll<Gtk.Label>(root).FirstOrDefault(label => label.HasCssClass("recovery-key")) is { } label ? string.Concat(label.GetText().Where(character => !char.IsWhiteSpace(character))) : null;

    private static bool Shows(Adw.Dialog dialog, string text) => Find<Gtk.Label>(dialog, label => label.GetMapped() && label.GetText() == text) is not null;

    private static string View(Adw.Dialog dialog) => dialog.GetName() switch
    {
        ChangeRecoveryKeyDialog.Name => Find<Adw.NavigationView>(dialog, _ => true)?.GetVisiblePage()?.GetTag() ?? "none",
        UnlinkDialog.Name => Find<Gtk.Stack>(dialog, stack => stack.GetChildByName(UnlinkDialog.AskingChild) is not null)?.GetVisibleChildName() ?? "none",
        _ => "none",
    };

    private static string ShownTitle(Adw.Dialog dialog) =>
        Find<Adw.WindowTitle>(dialog, title => title.GetMapped() && title.GetTitle().Length > 0)?.GetTitle()
        ?? Find<Adw.StatusPage>(dialog, status => status.GetMapped() && status.GetTitle() is { Length: > 0 })?.GetTitle()
        ?? Find<Gtk.Label>(dialog, label => label.GetMapped() && label.HasCssClass("title-3") && label.GetAccessibleRole() == Gtk.AccessibleRole.Heading)?.GetText()
        ?? string.Empty;

    private static string HeaderButtons(Adw.Dialog dialog) =>
        Find<Adw.HeaderBar>(dialog, _ => true) is { } header
            ? string.Join(',', FindAll<Gtk.Button>(header).Where(button => button.GetVisible() && button.GetLabel() is { Length: > 0 }).Select(button => $"{button.GetLabel()}/{button.IsSensitive()}"))
            : "none";

    private void ReportDestructive(Adw.Dialog? dialog, string argument)
    {
        var (label, path) = Split(argument);
        var model = services.Model;
        var settings = window.CreatedPage(MainWindow.Settings) as SettingsPage;
        var line = string.Join(
            ' ',
            label,
            $"dialog={dialog?.GetName() ?? "none"}",
            $"view={(dialog is null ? "none" : View(dialog))}",
            $"title={(dialog is null ? string.Empty : ShownTitle(dialog))}",
            $"buttons={(dialog is null ? "none" : HeaderButtons(dialog))}",
            $"key-length={(dialog is null ? 0 : ShownKey(dialog)?.Length ?? 0)}",
            $"unlinking-shown={dialog is not null && Shows(dialog, Text.SettingsUnlinking)}",
            $"not-opened={dialog is not null && Shows(dialog, Text.SettingsDeleteBackupNotOpened)}",
            $"alert={services.Dialogs.IsAlertOpen}",
            $"focused={Focused()}",
            $"window-active={services.Host.Window?.GetIsActive() == true}",
            $"owner-asks={owner.Reasons.Count}",
            $"helper={services.HelperVersion ?? "none"}",
            $"change-key-row={(settings is null ? "none" : Find<Adw.ActionRow>(settings.Root, row => row.GetName() == SecurityGroup.ChangeKeyRow) is { } row ? $"{row.IsSensitive()}/{row.GetSubtitle()?.Length ?? 0}" : "none")}",
            $"deletion={model.BackupDeletion.GetType().Name}",
            $"activity={model.Activity?.ToString() ?? "none"}",
            $"shows-flow={services.Shell.ShowsFlowPage}",
            $"signed-in={model.SignedIn}",
            $"settings-page={settings is not null}",
            $"settings-released={(rememberedSettings is { } remembered ? Released(remembered).ToString() : "unknown")}",
            $"key-changed={(rememberedKey is null ? "unknown" : (model.RecoveryKey() != rememberedKey).ToString())}",
            $"snapshots={model.Snapshots.Count}",
            $"startup-failure={model.ConfigLoadFailure ?? "none"}",
            $"last-error={model.LastError ?? "none"}");
        File.AppendAllText(path, line + "\n");
    }
}
