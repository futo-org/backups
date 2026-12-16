using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class ScheduleGroup
{
    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-schedule", Text.SettingsScheduledBackups, Text.SettingsConditionsFooter);

        var keepAwake = Rows.Switch(Text.SettingsKeepAwake, Text.SettingsKeepAwakeHint);
        bindings.Switch(keepAwake, settings, nameof(SettingsViewModel.KeepAwake), () => settings.KeepAwake, value => settings.KeepAwake = value);
        var power = Rows.Switch(Text.SettingsOnlyOnPower, Text.SettingsOnlyOnPowerHint);
        bindings.Switch(power, settings, nameof(SettingsViewModel.OnlyOnPower), () => settings.OnlyOnPower, value => settings.OnlyOnPower = value);
        var ethernet = Rows.Switch(Text.SettingsOnlyOnEthernet, Text.SettingsOnlyOnEthernetHint);
        bindings.Switch(ethernet, settings, nameof(SettingsViewModel.OnlyOnEthernet), () => settings.OnlyOnEthernet, value => settings.OnlyOnEthernet = value);
        var display = Rows.Switch(Text.SettingsOnlyWithDisplay, Text.SettingsOnlyWithDisplayHint);
        bindings.Switch(display, settings, nameof(SettingsViewModel.OnlyWithDisplay), () => settings.OnlyWithDisplay, value => settings.OnlyWithDisplay = value);

        var usbLabels = Gtk.StringList.New([]);
        var usb = Rows.Combo(Text.SettingsOnlyWithUsb, Text.SettingsOnlyWithUsbHint, usbLabels);
        bindings.Strings(usbLabels, settings, nameof(SettingsViewModel.UsbLabels), () => settings.UsbLabels);
        bindings.Selected(usb, settings, nameof(SettingsViewModel.UsbIndex), () => settings.UsbIndex, value => settings.UsbIndex = value);
        bindings.WhileMapped(usb, context.Services.Platform.WatchUsbDevices);

        var runAnyway = Rows.Combo(Text.SettingsBackUpAnyway, Text.SettingsBackUpAnywayHint, Gtk.StringList.New([.. SettingsViewModel.RunAnywayLabels]));
        bindings.Selected(runAnyway, settings, nameof(SettingsViewModel.RunAnywayIndex), () => settings.RunAnywayIndex, value => settings.RunAnywayIndex = value);
        bindings.Visible(runAnyway, settings, nameof(SettingsViewModel.ShowsRunAnyway), () => settings.ShowsRunAnyway);

        var waiting = Rows.Notice();
        context.Message(waiting, settings, nameof(SettingsViewModel.WaitingText), () => settings.WaitingText);

        group.Add(keepAwake);
        group.Add(power);
        group.Add(ethernet);
        group.Add(display);
        group.Add(usb);
        group.Add(runAnyway);
        group.Add(waiting.Row);
        return group;
    }
}
