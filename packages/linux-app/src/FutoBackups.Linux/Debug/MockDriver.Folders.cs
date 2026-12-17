using System.Diagnostics;

using FutoBackups.Core.Util;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Pages;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Debug;

public sealed partial class MockDriver
{
    private void Folders(string command)
    {
        var (name, argument) = Split(command);
        var page = window.CreatedPage(MainWindow.Folders) as FoldersPage;
        switch (name)
        {
            case "clear":
                services.Model.UpdateConfig(config => config with { Folders = [] });
                break;
            case "builtins-clear":
                services.Model.RemoveExclusions([.. services.Model.Config.Excludes.Where(services.Model.IsDefaultExclusion)]);
                break;
            case "pick":
                services.Pickers.AnswerNextFolderPick(HomePaths(argument));
                break;
            case "exclude":
                foreach (var pattern in argument.Split('|'))
                {
                    services.Model.AddExclusionPattern(pattern);
                }

                break;
            case "enter" when page is not null:
                DropSignals.Enter(page.DropTarget);
                break;
            case "leave" when page is not null:
                DropSignals.Leave(page.DropTarget);
                break;
            case "drop" when page is not null:
                var accepted = DropSignals.Drop(page.DropTarget, HomePaths(argument));
                Pump(() => page.PendingAdd.IsCompleted, TimeSpan.FromSeconds(5));
                GC.Collect();
                GC.WaitForPendingFinalizers();
                GC.Collect();
                Console.Error.WriteLine($"mock drop of {argument}: accepted={accepted}");
                break;
            case "expand" when page is not null:
                page.BuiltInExpander.SetExpanded(argument != "false");
                break;
            case "top" or "bottom" when page is not null && Find<Gtk.ScrolledWindow>(page.Root, scroller => scroller.GetMapped()) is { } scroller:
                var adjustment = scroller.GetVadjustment();
                adjustment.SetValue(name == "top" ? adjustment.GetLower() : adjustment.GetUpper() - adjustment.GetPageSize());
                break;
            case "menu" when page?.Row(argument) is { } row:
                row.OpenMenu();
                break;
            case "report":
                ReportFolders(page, argument);
                break;
            case "exclusions-open":
                openedExclusions = ExclusionListDialog.Show(services).Shown is { } shown ? new WeakReference(shown) : null;
                break;
            case "exclusions-released":
                ReportExclusionsReleased(argument);
                break;
        }
    }

    private IReadOnlyList<string> HomePaths(string argument) =>
        [.. argument.Split('|', StringSplitOptions.RemoveEmptyEntries).Select(path => Path.IsPathRooted(path) ? path : Path.Combine(services.Model.Home, path))];

    private void ReportFolders(FoldersPage? page, string argument)
    {
        var (label, path) = Split(argument);
        var model = services.Model;
        var dialog = services.Host.Window?.GetVisibleDialog();
        var list = dialog is null ? null : Find<Gtk.ListView>(dialog, view => view.GetName() == ExclusionListDialog.ListName);
        var selection = list?.GetModel() as Gtk.MultiSelection;
        var rows = selection?.GetNItems() ?? 0;
        uint selected = 0;
        for (uint index = 0; index < rows; index++)
        {
            if (selection!.IsSelected(index))
            {
                selected++;
            }
        }

        var line = string.Join(
            ' ',
            label,
            $"folders={string.Join(',', model.Config.Folders.Select(folder => Format.AbbreviatedPath(folder, model.Home, PathStyle.Unix)))}",
            $"excluded={model.CustomExclusions.Count}",
            $"builtins={page?.ViewModel.BuiltInExclusions.Count}",
            $"expanded={page?.BuiltInExpander.GetExpanded()}",
            $"pattern={(page?.PatternPopover.GetVisible() == true ? "open" : "closed")}",
            $"pattern-error={page?.ViewModel.PatternError ?? "none"}",
            $"dialog={dialog?.GetTitle() ?? "none"}",
            $"rows={rows}",
            $"selected={selected}",
            $"focus={FocusName()}",
            $"error={model.LastError ?? "none"}",
            $"compact={page?.Compact}",
            $"page-min-width={MinimumWidth(page?.Root)}",
            $"header-min-widths={string.Join(',', HeaderWidths())}");
        File.AppendAllText(path, line + "\n");
    }

    private void ReportExclusionsReleased(string argument)
    {
        var (label, path) = Split(argument);
        var released = openedExclusions is { } opened && Released(opened);
        File.AppendAllText(path, $"{label} opened={openedExclusions is not null} released={released}\n");
        openedExclusions = null;
    }

    private static bool Released(WeakReference opened)
    {
        for (var round = 0; round < 10; round++)
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
            GC.Collect();
            Pump(() => false, TimeSpan.FromMilliseconds(100));
            if (!opened.IsAlive) return true;
        }

        return false;
    }

    private static void Pump(Func<bool> done, TimeSpan limit)
    {
        var context = GLib.MainContext.Default();
        var waited = Stopwatch.StartNew();
        while (!done() && waited.Elapsed < limit)
        {
            if (!context.Iteration(false))
            {
                Thread.Sleep(10);
            }
        }
    }

    private static int MinimumWidth(Gtk.Widget? widget)
    {
        if (widget is null) return 0;
        widget.Measure(Gtk.Orientation.Horizontal, -1, out var minimum, out _, out _, out _);
        return minimum;
    }

    private IEnumerable<int> HeaderWidths() =>
        services.Host.Window is { } root ? FindAll<Adw.HeaderBar>(root).Where(header => header.GetMapped()).Select(header => MinimumWidth(header)) : [];

    private string FocusName()
    {
        for (var widget = services.Host.Window?.GetFocus(); widget is not null; widget = widget.GetParent())
        {
            var name = widget.GetName();
            if (!name.StartsWith("Gtk", StringComparison.Ordinal) && !name.StartsWith("Adw", StringComparison.Ordinal)) return name;
        }

        return "none";
    }
}
