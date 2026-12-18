using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class BandwidthGroup
{
    public const string LimitEntry = "settings-upload-limit";
    public const string QuietHoursRow = "settings-quiet-hours";
    public const string QuietStartButton = "settings-quiet-start";
    public const string QuietEndButton = "settings-quiet-end";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-bandwidth", Text.SettingsBandwidth);

        var limit = Rows.Action(Text.SettingsUploadLimit, Text.SettingsUploadLimitHint);
        var entry = SettingsContext.SuffixEntry(limit, LimitEntry, 9, Text.SettingsUploadLimit, Text.SettingsUploadLimitHint);
        entry.SetAlignment(1);
        entry.SetPlaceholderText(Text.SettingsUnlimited);
        entry.SetInputPurpose(Gtk.InputPurpose.Digits);
        context.Draft(entry, settings.Limit);
        var limitError = Rows.Error();
        context.Message(limitError, settings.Limit, nameof(TextSetting.Error), () => settings.Limit.Error);
        var limitNote = Rows.Notice();
        bindings.On(settings, [nameof(SettingsViewModel.IsS3On), nameof(SettingsViewModel.BandwidthNote)], () => limitNote.Set(settings.IsS3On ? settings.BandwidthNote : string.Empty));

        var fullSpeed = Rows.Switch(Text.SettingsFullSpeedAtNight, Text.SettingsFullSpeedAtNightHint);
        bindings.Switch(fullSpeed, settings, nameof(SettingsViewModel.FullSpeedAtNight), () => settings.FullSpeedAtNight, value => settings.FullSpeedAtNight = value);
        bindings.Visible(fullSpeed, settings, nameof(SettingsViewModel.HasUploadLimit), () => settings.HasUploadLimit);

        var hours = Rows.Action(Text.SettingsHours);
        hours.SetName(QuietHoursRow);
        var from = new TimeEntry(Text.SettingsFromLabel, 1, () => settings.QuietStart, value => settings.QuietStart = value, settings, nameof(SettingsViewModel.QuietStart), () => settings.HasQuietError, nameof(SettingsViewModel.HasQuietError), settings.WaitForQuietHoursAsync);
        var to = new TimeEntry(Text.SettingsToLabel, 1, () => settings.QuietEnd, value => settings.QuietEnd = value, settings, nameof(SettingsViewModel.QuietEnd), () => settings.HasQuietError, nameof(SettingsViewModel.HasQuietError), settings.WaitForQuietHoursAsync);
        bindings.Add(from);
        bindings.Add(to);
        from.Root.SetName(QuietStartButton);
        to.Root.SetName(QuietEndButton);
        var separator = Gtk.Label.New(Text.SettingsHoursTo);
        separator.AddCssClass("dim-label");
        var range = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        range.SetValign(Gtk.Align.Center);
        range.Append(from.Root);
        range.Append(separator);
        range.Append(to.Root);
        hours.AddSuffix(range);
        bindings.Visible(hours, settings, nameof(SettingsViewModel.ShowsQuietHours), () => settings.ShowsQuietHours);
        var quietError = Rows.Error();
        context.Message(quietError, settings, nameof(SettingsViewModel.QuietError), () => settings.QuietError);
        var quietNote = Rows.Notice();
        bindings.On(settings, nameof(SettingsViewModel.IsS3On), () => quietNote.Set(settings.IsS3On ? Text.SettingsBandwidthS3AtStart : string.Empty));

        group.Add(limit);
        group.Add(limitError.Row);
        group.Add(limitNote.Row);
        group.Add(fullSpeed);
        group.Add(hours);
        group.Add(quietError.Row);
        group.Add(quietNote.Row);
        return group;
    }
}
