using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class DiagnosticsGroup
{
    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-diagnostics", Text.SettingsDiagnostics);

        var usage = Rows.Action(Text.SettingsUsageData, settings.TelemetryStatus);
        bindings.On(settings, nameof(SettingsViewModel.TelemetryStatus), () => usage.SetSubtitle(settings.TelemetryStatus));
        var support = Rows.Combo(Text.SettingsSupportMode, Text.SettingsSupportModeHint, Gtk.StringList.New([.. SettingsViewModel.SupportRunLabels]));
        bindings.Selected(support, settings, nameof(SettingsViewModel.SupportRunsIndex), () => settings.SupportRunsIndex, value => settings.SupportRunsIndex = value);
        var names = Rows.Switch(Text.SettingsSupportIncludeNames, Text.SettingsSupportIncludeNamesHint);
        bindings.Switch(names, settings, nameof(SettingsViewModel.SupportIncludesNames), () => settings.SupportIncludesNames, value => settings.SupportIncludesNames = value);
        bindings.Visible(names, settings, nameof(SettingsViewModel.ShowsSupportNames), () => settings.ShowsSupportNames);
        var share = Rows.Switch(Text.SettingsSupportShare, Text.SettingsSupportShareHint);
        bindings.Switch(share, settings, nameof(SettingsViewModel.SupportShares), () => settings.SupportShares, value => settings.SupportShares = value);
        bindings.Visible(share, settings, nameof(SettingsViewModel.ShowsSupportShare), () => settings.ShowsSupportShare);

        group.Add(usage);
        group.Add(support);
        group.Add(names);
        group.Add(share);
        return group;
    }
}
