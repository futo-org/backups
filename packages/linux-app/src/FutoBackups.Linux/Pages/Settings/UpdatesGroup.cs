using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class UpdatesGroup
{
    public const string Name = "settings-updates";
    public const string CheckNowButton = "settings-check-now";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var updater = context.Services.Updater;
        var bindings = context.Bindings;
        var group = SettingsContext.Group(Name, Text.SettingsUpdates);

        var version = Rows.Action(Text.SettingsUpdates, settings.VersionText);
        bindings.On(settings, nameof(SettingsViewModel.VersionText), () => version.SetSubtitle(settings.VersionText));
        var openSoftware = SettingsContext.Button(Text.UpdatesRestartNow);
        bindings.Clicked(openSoftware, updater.OpenSoftware);
        bindings.Visible(openSoftware, updater, nameof(LinuxUpdater.ReadyVersion), () => updater.ReadyVersion is not null);
        var checkNow = SettingsContext.Button(Text.SettingsCheckNow);
        checkNow.SetName(CheckNowButton);
        bindings.Clicked(checkNow, () =>
        {
            if (settings.CheckForUpdatesCommand.CanExecute(null))
            {
                settings.CheckForUpdatesCommand.Execute(null);
            }
        });
        var focus = new FocusReturn(checkNow);
        bindings.On(settings, nameof(SettingsViewModel.CanCheckForUpdates), () =>
        {
            if (!settings.CanCheckForUpdates)
            {
                focus.Leave(() => checkNow.SetSensitive(false));
                return;
            }

            checkNow.SetSensitive(true);
            focus.Return(checkNow);
        });
        bindings.Visible(checkNow, settings, nameof(SettingsViewModel.UpdatesAvailable), () => settings.UpdatesAvailable);
        var actions = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        actions.SetValign(Gtk.Align.Center);
        actions.Append(openSoftware);
        actions.Append(checkNow);
        context.WhenCompact(compact => actions.SetOrientation(compact ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal));
        version.AddSuffix(actions);

        var automatic = Rows.Switch(Text.CommonCheckForUpdatesAutomatically);
        bindings.Switch(automatic, settings, nameof(SettingsViewModel.AutomaticUpdateChecks), () => settings.AutomaticUpdateChecks, value => settings.AutomaticUpdateChecks = value);
        bindings.Visible(automatic, settings, nameof(SettingsViewModel.UpdatesAvailable), () => settings.UpdatesAvailable);

        group.Add(version);
        group.Add(automatic);
        return group;
    }
}
