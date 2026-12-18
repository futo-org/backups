using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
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
        AddReport(group, context);
        return group;
    }

    private static void AddReport(Adw.PreferencesGroup group, SettingsContext context)
    {
        var services = context.Services;
        var report = new DiagnosticReportViewModel(() => services.Model.CollectDiagnosticReportAsync(),
            services.ReportClipboard, services.Pickers, TimeProvider.System);
        var row = Rows.Action(Text.SettingsDiagnosticReport, Text.SettingsDiagnosticReportHint);
        row.SetName("settings-diagnostic-report");
        var error = Rows.Error();
        var buttons = new List<(Gtk.Button Button, FocusReturn Focus)>();
        foreach (var (name, label, accessibleName, command) in ReportButtons(report))
        {
            var button = SettingsContext.Button(label);
            button.SetName(name);
            A11y.Rename(button, accessibleName);
            context.Bindings.Clicked(button, () =>
            {
                if (command.CanExecute(null)) command.Execute(null);
            });
            row.AddSuffix(button);
            buttons.Add((button, new FocusReturn(button)));
        }

        context.Bindings.On(report, nameof(report.Busy), () =>
        {
            if (report.Busy)
            {
                foreach (var (_, focus) in buttons) focus.Arm();
                foreach (var (button, _) in buttons) button.SetSensitive(false);
                foreach (var (_, focus) in buttons) focus.Displaced();
            }
            else
            {
                foreach (var (button, _) in buttons) button.SetSensitive(true);
                foreach (var (button, focus) in buttons) focus.Return(button);
            }
        });

        context.Message(error, report, nameof(report.Error), () => report.Error);
        void Confirm(string text)
        {
            var toast = Toaster.Plain(text);
            toast.SetTimeout(2);
            Toaster.Add(context.Toasts(), toast);
            A11y.Announce(row, text, Gtk.AccessibleAnnouncementPriority.Medium);
        }

        report.Confirmed += Confirm;
        context.Bindings.OnDispose(() => report.Confirmed -= Confirm);
        group.Add(row);
        group.Add(error.Row);
    }

    internal static (string Name, string Label, string AccessibleName, IAsyncRelayCommand Command)[] ReportButtons(DiagnosticReportViewModel report) =>
    [
        ("settings-diagnostic-copy", Text.SettingsDiagnosticReportCopy, Text.SettingsDiagnosticReportCopyAccessible, report.CopyCommand),
        ("settings-diagnostic-save", Text.SettingsDiagnosticReportSave, Text.SettingsDiagnosticReportSaveAccessible, report.SaveCommand),
    ];
}
