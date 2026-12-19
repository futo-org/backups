using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class GeneralGroup
{
    public const string OpenAtLoginRow = "settings-open-at-login";
    public const string LoginItemsSkippedRow = "settings-login-items-skipped";

    public static readonly Uri LoginItemsHelp = new(Links.Help, "/help/troubleshooting#backups-do-not-run-after-a-restart");

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var services = context.Services;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-general", Text.SettingsGeneral);

        var openAtLogin = Rows.Switch(Text.SettingsOpenAtLogin, Text.SettingsOpenAtLoginHint);
        openAtLogin.SetName(OpenAtLoginRow);
        bindings.Switch(openAtLogin, settings, nameof(SettingsViewModel.LaunchAtLogin), () => settings.LaunchAtLogin, value => settings.LaunchAtLogin = value);

        var skipped = Rows.Action(Text.SettingsOpenAtLoginSkipped);
        skipped.SetName(LoginItemsSkippedRow);
        skipped.AddPrefix(SettingsContext.Decoration(LinuxIcons.Warning, "warning"));
        var learnMore = SettingsContext.Button(Text.CommonLearnMore);
        bindings.Clicked(learnMore, () => services.Browser.Open(LoginItemsHelp));
        skipped.AddSuffix(learnMore);
        void Refresh() => skipped.SetVisible(services.Autostart.LoginItemsSkipped && settings.LaunchAtLogin);
        bindings.On(settings, nameof(SettingsViewModel.LaunchAtLogin), Refresh);
        services.Autostart.LoginItemsSkippedChanged += Refresh;
        bindings.OnDispose(() => services.Autostart.LoginItemsSkippedChanged -= Refresh);

        var notify = Rows.Switch(Text.SettingsNotifyOnFailure, Text.SettingsNotifyOnFailureHint);
        bindings.Switch(notify, settings, nameof(SettingsViewModel.FailureNotifications), () => settings.FailureNotifications, value => settings.FailureNotifications = value);

        group.Add(openAtLogin);
        group.Add(skipped);
        group.Add(notify);
        return group;
    }
}
