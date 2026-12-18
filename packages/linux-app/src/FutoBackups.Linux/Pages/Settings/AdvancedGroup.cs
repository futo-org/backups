using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class AdvancedGroup
{
    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-advanced", Text.SettingsAdvanced);

        var performance = Rows.Expander(Text.SettingsPerformance, Text.SettingsChangesApply);
        var uploadLabels = Gtk.StringList.New([]);
        var uploads = Rows.Combo(Text.SettingsSimultaneousUploads, settings.SimultaneousUploadsHint, uploadLabels);
        bindings.On(settings, nameof(SettingsViewModel.SimultaneousUploadsHint), () => uploads.SetSubtitle(settings.SimultaneousUploadsHint));
        bindings.Strings(uploadLabels, settings, nameof(SettingsViewModel.UploadLabels), () => settings.UploadLabels);
        bindings.Selected(uploads, settings, nameof(SettingsViewModel.UploadConnectionsIndex), () => settings.UploadConnectionsIndex, value => settings.UploadConnectionsIndex = value);
        var reads = Rows.Combo(Text.SettingsFilesReadAtOnce, Text.SettingsFilesReadAtOnceHint, Gtk.StringList.New([.. SettingsViewModel.ParallelismLabels]));
        bindings.Selected(reads, settings, nameof(SettingsViewModel.ReadConcurrencyIndex), () => settings.ReadConcurrencyIndex, value => settings.ReadConcurrencyIndex = value);
        performance.AddRow(uploads);
        performance.AddRow(reads);

        group.Add(performance);
        return group;
    }
}
