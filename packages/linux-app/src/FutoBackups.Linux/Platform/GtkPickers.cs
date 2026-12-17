using FutoBackups.Core.Onboarding;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class GtkPickers(WindowHost host, IKnownFolders known) : IPickers
{
    public async Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        var dialog = Dialog(commitText, startIn);
        var folder = await Run(() => dialog.SelectFolderAsync(host.Window));
        return Native(folder);
    }

    public async Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        var dialog = Dialog(commitText, startIn);
        var folders = await Run(() => dialog.SelectMultipleFoldersAsync(host.Window));
        if (folders is null) return [];
        var paths = new List<string>();
        for (uint index = 0; index < folders.GetNItems(); index++)
        {
            if (Native(folders.GetObject(index) as Gio.File) is { } path)
            {
                paths.Add(path);
            }
        }

        return paths;
    }

    public async Task<string?> PickFileAsync()
    {
        var dialog = Gtk.FileDialog.New();
        dialog.SetModal(true);
        return Native(await Run(() => dialog.OpenAsync(host.Window)));
    }

    public async Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension)
    {
        var dialog = Gtk.FileDialog.New();
        dialog.SetModal(true);
        dialog.SetInitialName(suggestedName.EndsWith(extension, StringComparison.OrdinalIgnoreCase) ? suggestedName : suggestedName + extension);
        dialog.SetInitialFolder(Gio.FileHelper.NewForPath(known.PathOf(StandardFolder.Documents)));
        var filter = Gtk.FileFilter.New();
        filter.SetName(typeName);
        filter.AddSuffix(extension.TrimStart('.'));
        var filters = Gio.ListStore.New(Gtk.FileFilter.GetGType());
        filters.Append(filter);
        dialog.SetFilters(filters);
        dialog.SetDefaultFilter(filter);
        Gio.File? file;
        try
        {
            file = await dialog.SaveAsync(host.Window);
        }
        catch (GLib.GException error) when (error.Matches(Gtk.DialogError.Dismissed) || error.Matches(Gtk.DialogError.Cancelled))
        {
            return null;
        }
        catch (GLib.GException error)
        {
            Log.Warn($"the file chooser failed: {error.Message}");
            throw new IOException(error.Message, error);
        }

        if (file is null) return null;
        return Native(file) ?? throw new IOException(file.GetUri());
    }

    private Gtk.FileDialog Dialog(string? commitText, StandardFolder? startIn)
    {
        var dialog = Gtk.FileDialog.New();
        dialog.SetModal(true);
        if (commitText is not null)
        {
            dialog.SetAcceptLabel(commitText);
        }

        dialog.SetInitialFolder(Gio.FileHelper.NewForPath(known.PathOf(startIn ?? StandardFolder.Documents)));
        return dialog;
    }

    private static string? Native(Gio.File? file)
    {
        if (file?.GetPath() is not { Length: > 0 } path) return null;
        var portal = Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR") is { Length: > 0 } runtime ? Path.Combine(runtime, "doc") + "/" : null;
        return portal is not null && path.StartsWith(portal, StringComparison.Ordinal) ? null : path;
    }

    private static async Task<T?> Run<T>(Func<Task<T?>> show)
        where T : class
    {
        try
        {
            return await show();
        }
        catch (GLib.GException error)
        {
            if (!error.Matches(Gtk.DialogError.Dismissed) && !error.Matches(Gtk.DialogError.Cancelled))
            {
                Log.Warn($"the file chooser failed: {error.Message}");
            }

            return null;
        }
    }
}
