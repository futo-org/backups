using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class AccountGroup
{
    public const string NameEntry = "settings-backup-name";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-account");

        var account = Rows.Action(settings.Email, settings.ServerLine);
        var avatar = Adw.Avatar.New(40, settings.Email, true);
        A11y.Hidden(avatar);
        account.AddPrefix(avatar);
        var signOut = SettingsContext.Button(Text.CommonSignOut, "destructive-action");
        var signIn = SettingsContext.Button(Text.CommonSignIn, "suggested-action");
        bindings.Command(signOut, context.Services.Status.SignOutCommand);
        bindings.Command(signIn, context.Services.Status.SignInCommand);
        bindings.Visible(signOut, settings.Model, nameof(AppModel.SessionExpired), () => !settings.Model.SessionExpired);
        bindings.Visible(signIn, settings.Model, nameof(AppModel.SessionExpired), () => settings.Model.SessionExpired);
        account.AddSuffix(signOut);
        account.AddSuffix(signIn);
        bindings.On(settings, nameof(SettingsViewModel.Email), () =>
        {
            account.SetTitle(settings.Email);
            avatar.SetText(settings.Email);
        });
        bindings.On(settings, nameof(SettingsViewModel.ServerLine), () => account.SetSubtitle(settings.ServerLine));

        var storage = Rows.Action(Text.SettingsStorage, settings.StorageText);
        var manage = SettingsContext.Button(Text.SettingsManageAccount);
        bindings.Command(manage, settings.OpenAccountCommand);
        storage.AddSuffix(manage);
        bindings.On(settings, nameof(SettingsViewModel.StorageText), () => storage.SetSubtitle(settings.StorageText));

        var name = Rows.Action(Text.SettingsBackupName, Text.SettingsBackupNameHint);
        var entry = SettingsContext.SuffixEntry(name, NameEntry, 14, Text.SettingsBackupName, Text.SettingsBackupNameHint);
        context.Draft(entry, settings.Name);
        var error = Rows.Error();
        context.Message(error, settings.Name, nameof(TextSetting.Error), () => settings.Name.Error);

        group.Add(account);
        group.Add(storage);
        group.Add(name);
        group.Add(error.Row);
        return group;
    }
}
