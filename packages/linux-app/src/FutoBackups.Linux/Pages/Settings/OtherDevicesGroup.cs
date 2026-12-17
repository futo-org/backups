using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class OtherDevicesGroup
{
    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var group = SettingsContext.Group("settings-other-devices", Text.SettingsOtherDevices);
        var rows = new List<Adw.ActionRow>();
        context.Bindings.Visible(group, settings, nameof(SettingsViewModel.HasOtherDevices), () => settings.HasOtherDevices);
        context.Bindings.On(settings, nameof(SettingsViewModel.OtherDevices), () =>
        {
            foreach (var row in rows)
            {
                group.Remove(row);
            }

            rows.Clear();
            foreach (var device in settings.OtherDevices)
            {
                var row = Rows.Action(device.Name, device.Detail);
                row.AddPrefix(SettingsContext.Decoration(LinuxIcons.Computer));
                rows.Add(row);
                group.Add(row);
            }
        });
        return group;
    }
}
