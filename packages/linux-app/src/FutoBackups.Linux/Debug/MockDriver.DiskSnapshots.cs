using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver
{
    private void DiskSnapshots(string command)
    {
        var (name, argument) = Split(command);
        var mock = services.Snapshots.Source as MockDiskSnapshots;
        switch (name)
        {
            case "helper" or "helper-without-refresh" when mock is not null && Enum.TryParse<MockHelper>(argument, true, out var helper):
                mock.Helper = helper;
                if (name == "helper-without-refresh") return;
                break;
            case "mounts" when mock is not null:
                mock.HasMounts = argument != "off";
                break;
            case "setting":
                services.Model.SetDiskSnapshots(argument != "off");
                break;
            case "folders" when int.TryParse(argument, CultureInfo.InvariantCulture, out var count):
                var projects = Enumerable.Range(1, count).Select(index => Path.Combine(services.Model.Home, MockDiskSnapshots.ProjectPrefix + index.ToString(CultureInfo.InvariantCulture))).ToList();
                foreach (var project in projects)
                {
                    Directory.CreateDirectory(project);
                }

                services.Model.UpdateConfig(config => config with { Folders = projects });
                break;
            case "focus" when window.CreatedPage(MainWindow.Settings) is SettingsPage settings && FindAll<Adw.ActionRow>(settings.Root).FirstOrDefault(row => row.GetName() == DiskSnapshotsGroup.SourceRowPrefix + argument) is { } source:
                source.GrabFocus();
                return;
            case "report":
                ReportDiskSnapshots(argument);
                return;
        }

        services.Snapshots.Refresh();
        Pump(() => services.Snapshots.Pending.IsCompleted, TimeSpan.FromSeconds(5));
    }

    private void ReportDiskSnapshots(string argument)
    {
        var (label, path) = Split(argument);
        var status = services.Snapshots;
        var home = services.Model.Home;
        var folders = window.CreatedPage(MainWindow.Folders) as FoldersPage;
        var settings = window.CreatedPage(MainWindow.Settings) as SettingsPage;
        string Shown(Gtk.Widget? root, string widget, Func<Gtk.Widget, string> read) =>
            root is not null && Find<Gtk.Widget>(root, found => found.GetName() == widget) is { } found ? read(found) : "none";
        var rows = folders is null
            ? []
            : services.Model.Config.Folders.Select(folder => $"{Format.AbbreviatedPath(folder, home, PathStyle.Unix)}=[{string.Join('|', folders.Row(Path.GetFileName(folder))?.SnapshotStatus is { } box && box.GetVisible() ? FindAll<Gtk.Label>(box).Select(text => text.GetText()) : [])}]");
        var sources = settings is null ? [] : FindAll<Adw.ActionRow>(settings.Root).Where(row => row.GetName().StartsWith(DiskSnapshotsGroup.SourceRowPrefix, StringComparison.Ordinal) && row.GetVisible()).Select(row => $"{row.GetTitle()}=[{row.GetSubtitle()?.Replace('\n', '|')}]");
        var line = string.Join(
            ' ',
            label,
            $"helper={status.Helper}",
            $"enabled={status.IsEnabled}",
            $"probing={status.IsProbing}",
            $"toggle={Shown(settings?.Root, DiskSnapshotsGroup.ToggleRow, row => $"{((Adw.SwitchRow)row).GetActive()}/{row.GetSensitive()}")}",
            $"helper-row={Shown(settings?.Root, DiskSnapshotsGroup.HelperRow, row => row.GetVisible() ? ((Adw.ActionRow)row).GetTitle() : "hidden")}",
            $"focus={FocusName()}",
            $"folders={string.Join(';', rows)}",
            $"sources={string.Join(';', sources)}",
            $"history-partial={window.ShownHistory?.SnapshotRows.Count(row => row.Item?.IsPartialDiskSnapshot == true && row.Root.GetTooltipText() == Text.HistoryPartialSnapshot) ?? -1}",
            $"warnings={string.Join('|', services.Model.Config.LastRun?.Warnings?.Items.Select(item => $"{Format.AbbreviatedPath(item.Path, home, PathStyle.Unix)}: {item.Reason}") ?? [])}");
        File.AppendAllText(path, line + "\n");
    }
}
