using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class GeneralGroup
{
    public const string OpenAtLoginRow = "settings-open-at-login";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-general", Text.SettingsGeneral);

        var openAtLogin = Rows.Switch(Text.SettingsOpenAtLogin, Text.SettingsOpenAtLoginHint);
        openAtLogin.SetName(OpenAtLoginRow);
        bindings.Switch(openAtLogin, settings, nameof(SettingsViewModel.LaunchAtLogin), () => settings.LaunchAtLogin, value => settings.LaunchAtLogin = value);
        var notify = Rows.Switch(Text.SettingsNotifyOnFailure, Text.SettingsNotifyOnFailureHint);
        bindings.Switch(notify, settings, nameof(SettingsViewModel.FailureNotifications), () => settings.FailureNotifications, value => settings.FailureNotifications = value);

        group.Add(openAtLogin);
        group.Add(notify);
        return group;
    }
}
