using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver
{
    private void Settings(string command)
    {
        var (name, argument) = Split(command);
        var page = window.CreatedPage(MainWindow.Settings) as SettingsPage;
        switch (name)
        {
            case "top" or "middle" or "bottom" when page is not null && Find<Gtk.ScrolledWindow>(page.Root, scroller => scroller.GetMapped()) is { } scroller:
                var adjustment = scroller.GetVadjustment();
                var end = adjustment.GetUpper() - adjustment.GetPageSize();
                adjustment.SetValue(name switch { "top" => adjustment.GetLower(), "bottom" => end, _ => (adjustment.GetLower() + end) / 2 });
                break;
            case "group" when page is not null:
                ScrollTo(page, argument);
                break;
            case "toggle" when page is not null && Find<Adw.SwitchRow>(page.Root, row => row.GetName() == argument) is { } toggled:
                toggled.SetActive(!toggled.GetActive());
                break;
            case "activate" when page is not null && Find<Adw.ActionRow>(page.Root, row => row.GetName() == argument) is { } activated:
                activated.Activate();
                break;
            case "focus" when page is not null && Find<Gtk.Widget>(page.Root, widget => widget.GetName() == argument) is { } focused:
                focused.GrabFocus();
                break;
            case "select" when page is not null && Split(argument) is var (row, index) && Find<Adw.ComboRow>(page.Root, combo => combo.GetName() == row) is { } combo:
                combo.SetSelected(uint.Parse(index, CultureInfo.InvariantCulture));
                break;
            case "type" when page is not null && Split(argument) is var (entryName, text) && Find<Gtk.Entry>(page.Root, entry => entry.GetName() == entryName) is { } typed:
                typed.SetText(text);
                break;
            case "custom-retention-error" when page is not null:
                Settings($"select:{SnapshotsGroup.RetentionRow}:{RetentionPresets.All.Length}");
                Settings($"type:{SnapshotsGroup.FieldEntryPrefix}{RetentionField.Daily.ToString().ToLowerInvariant()}:seven");
                Execute(page.ViewModel.Retention.ApplyCommand);
                break;
            case "quiet-hours" when page is not null:
                page.ViewModel.Limit.Draft = "500";
                Execute(page.ViewModel.Limit.ApplyCommand);
                page.ViewModel.FullSpeedAtNight = true;
                break;
            case "autostart-real":
                MockServices.Arm(MockServices.RealAutostart);
                break;
            case "login-items" when argument is "active" or "inactive":
                app.SetMockLoginItemsTargetActive(argument == "active");
                break;
            case "login-items" when argument.Length == 0:
                app.SetMockLoginItemsTargetActive(false);
                _ = Guard.Task(app.ReadLoginItemsAsync());
                break;
            case "feed":
                WriteFeed(argument);
                break;
            case "diagnostic-save":
                services.Pickers.AnswerNextSavePick(Path.GetFullPath(argument, Path.GetTempPath()));
                break;
            case "diagnostic-secrets":
                (services.ReportClipboard as MockReportClipboard)?.Clear();
                services.Model.LastError = "Authorization: Bearer mock-token";
                Log.Record("RESTIC_PASSWORD=mock-repository-password");
                break;
            case "diagnostic-report":
                var copied = (services.ReportClipboard as MockReportClipboard)?.Text;
                File.WriteAllText(argument, string.IsNullOrEmpty(copied) ? "FAIL: diagnostic clipboard has no text\n" : copied);
                break;
            case "report":
                ReportSettings(page, argument);
                break;
            case "owner-return" when Split(argument) is var (label, path):
                services.Host.WhenActiveWithin(LinuxPlatform.OwnerReturnMs, back => File.AppendAllText(path, $"{label} back-at-window={back}\n"));
                break;
        }
    }

    private static void WriteFeed(string version)
    {
        var feed = Path.Combine(MockServices.Folder, UpdateFeed.MockFileName);
        switch (version)
        {
            case "missing":
                File.Delete(feed);
                break;
            case "broken":
                File.WriteAllText(feed, "Package: futo-backups-helper\nVersion: 1.0.0-1\n");
                break;
            default:
                File.WriteAllText(feed, $"Package: futo-backups-helper\nVersion: {version}-1\nArchitecture: amd64\n\nPackage: {UpdateFeed.Package}\nVersion: {version}-1\nArchitecture: amd64\n");
                break;
        }
    }

    private static void ScrollTo(SettingsPage page, string group)
    {
        if (Find<Gtk.ScrolledWindow>(page.Root, scroller => scroller.GetMapped()) is not { } scroller || scroller.GetChild() is not { } content) return;
        if (Find<Adw.PreferencesGroup>(page.Root, found => found.GetName() == group) is not { } target) return;
        if (!target.ComputePoint(content, new Graphene.Point(), out var point)) return;
        var adjustment = scroller.GetVadjustment();
        adjustment.SetValue(Math.Clamp(adjustment.GetValue() + point.Y - 12, adjustment.GetLower(), adjustment.GetUpper() - adjustment.GetPageSize()));
    }

    private string Focused() => services.Host.Window?.GetFocus() is { } focus ? $"{focus.GetType().Name}:{focus.GetName()}:{(focus as Gtk.Button)?.GetLabel()}" : "none";

    private static int Scrolled(SettingsPage? page) =>
        page is not null && Find<Gtk.ScrolledWindow>(page.Root, scroller => scroller.GetMapped()) is { } scroller ? (int)scroller.GetVadjustment().GetValue() : -1;

    private static int MinimumWidth(SettingsPage? page)
    {
        if (page is null) return 0;
        page.Root.Measure(Gtk.Orientation.Horizontal, -1, out var minimum, out _, out _, out _);
        return minimum;
    }

    private void ReportSettings(SettingsPage? page, string argument)
    {
        var (label, path) = Split(argument);
        var model = services.Model;
        var settings = page?.ViewModel;
        string Shown<T>(string widget, Func<T, string> read)
            where T : Gtk.Widget => page is not null && Find<T>(page.Root, found => found.GetName() == widget) is { } found ? read(found) : "none";
        var line = string.Join(
            ' ',
            label,
            $"limit={model.Config.Throttle.BytesPerSec}",
            $"limit-draft={settings?.Limit.Draft}",
            $"limit-entry={Shown<Gtk.Entry>(BandwidthGroup.LimitEntry, entry => entry.GetText())}",
            $"limit-saved={settings?.Limit.IsSaved}",
            $"limit-error={settings?.Limit.Error}",
            $"name={model.ThisRepository?.Name}",
            $"name-draft={settings?.Name.Draft}",
            $"name-error={settings?.Name.Error}",
            $"launch-at-login={model.LaunchAtLogin}",
            $"launch-switch={Shown<Adw.SwitchRow>(GeneralGroup.OpenAtLoginRow, row => row.GetActive().ToString())}",
            $"login-items-skipped={services.Autostart.LoginItemsSkipped}",
            $"login-items-notice={Shown<Adw.ActionRow>(GeneralGroup.LoginItemsSkippedRow, row => row.GetVisible().ToString())}",
            $"write-once={model.Config.IsWriteOnce}",
            $"write-once-switch={Shown<Adw.SwitchRow>(SnapshotsGroup.WriteOnceRow, row => row.GetActive().ToString())}",
            $"retention={model.Config.SnapshotRetention.Summary}",
            $"retention-index={settings?.RetentionIndex}",
            $"retention-combo={Shown<Adw.ComboRow>(SnapshotsGroup.RetentionRow, row => row.GetSelected().ToString(CultureInfo.InvariantCulture))}",
            $"retention-field={Shown<Gtk.Entry>(SnapshotsGroup.FieldEntryPrefix + RetentionField.Daily.ToString().ToLowerInvariant(), entry => $"{entry.GetMapped()}/{entry.IsSensitive()}")}",
            $"retention-daily={settings?.Retention.Fields.Single(field => field.Field == RetentionField.Daily).Draft}",
            $"retention-saved={settings?.Retention.IsSaved}",
            $"retention-error={settings?.Retention.Error}",
            $"retention-choice-row={Shown<Adw.PreferencesRow>(SnapshotsGroup.RetentionErrorRow, row => row.GetVisible().ToString())}",
            $"retention-choice-error={settings?.RetentionError}",
            $"retention-reset={Shown<Gtk.Button>(SnapshotsGroup.ResetButton, button => button.IsSensitive().ToString())}",
            $"page={window.CurrentPage}",
            $"unsaved={string.Join(',', (page?.UnsavedSettings() ?? []).Select(setting => setting.Replace(' ', '-')))}",
            $"ready-version={services.Updater.ReadyVersion}",
            $"quiet={settings?.QuietStart:hh\\:mm}-{settings?.QuietEnd:hh\\:mm}",
            $"quiet-shown={Shown<Gtk.MenuButton>(BandwidthGroup.QuietStartButton, button => button.GetLabel() ?? string.Empty)}-{Shown<Gtk.MenuButton>(BandwidthGroup.QuietEndButton, button => button.GetLabel() ?? string.Empty)}",
            $"quiet-error={settings?.QuietError}",
            $"key-hidden={settings?.IsKeyHidden}",
            $"show-key={Shown<Gtk.Button>(SecurityGroup.ShowKeyButton, button => button.GetVisible().ToString())}",
            $"key-card={Shown<Adw.PreferencesRow>(SecurityGroup.RevealedKeyRow, row => row.GetVisible().ToString())}",
            $"card-key-length={(page is not null && Find<Adw.PreferencesRow>(page.Root, row => row.GetName() == SecurityGroup.RevealedKeyRow) is { } card ? FindAll<Gtk.Label>(card).FirstOrDefault(text => text.HasCssClass("recovery-key"))?.GetText().Length : 0)}",
            $"focus={services.Host.Window?.GetFocus()?.GetAncestor(Gtk.Entry.GetGType())?.GetName()}",
            $"focused={Focused()}",
            $"window-active={services.Host.Window?.GetIsActive() == true}",
            $"scrolled={Scrolled(page)}",
            $"page-minimum-width={MinimumWidth(page)}",
            $"usb-watch={services.Platform.WatchesUsbDevices}",
            $"last-error={model.LastError}");
        File.AppendAllText(path, line + "\n");
    }
}
