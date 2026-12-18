using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Strings;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class GtkPickers(WindowHost host, IKnownFolders known) : IPickers
{
    private readonly Queue<IReadOnlyList<string>> answers = [];
    private readonly Queue<string?> saveAnswers = [];

    public void AnswerNextFolderPick(IReadOnlyList<string> folders) => answers.Enqueue(folders);

    internal void AnswerNextSavePick(string? file) => saveAnswers.Enqueue(file);

    public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        if (answers.TryDequeue(out var answer)) return Task.FromResult<string?>(answer.Count > 0 ? answer[0] : null);
        var dialog = Dialog(commitText, startIn);
        return LocalPathAsync(() => dialog.SelectFolderAsync(host.Window));
    }

    public async Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null)
    {
        if (answers.TryDequeue(out var answer)) return answer;
        var dialog = Dialog(commitText, startIn);
        dialog.SetTitle(Text.FoldersAddFolder);
        var folders = await Run(() => dialog.SelectMultipleFoldersAsync(host.Window));
        if (folders is null) return [];
        var runtime = Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR");
        var paths = new List<string>();
        for (uint index = 0; index < folders.GetNItems(); index++)
        {
            if (NativePath.Of(folders.GetObject(index) as Gio.File, runtime) is { } path)
            {
                paths.Add(path);
            }
        }

        return paths;
    }

    public Task<string?> PickFileAsync()
    {
        var dialog = Gtk.FileDialog.New();
        dialog.SetModal(true);
        return LocalPathAsync(() => dialog.OpenAsync(host.Window));
    }

    public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension)
    {
        if (saveAnswers.TryDequeue(out var answer)) return Task.FromResult(answer);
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
        return LocalPathAsync(() => dialog.SaveAsync(host.Window));
    }

    private Gtk.FileDialog Dialog(string? commitText, StandardFolder? startIn)
    {
        var dialog = Gtk.FileDialog.New();
        dialog.SetModal(true);
        if (commitText is not null)
        {
            dialog.SetAcceptLabel(commitText);
        }

        var start = known.PathOf(startIn ?? StandardFolder.Documents);
        dialog.SetInitialFolder(Gio.FileHelper.NewForPath(Directory.Exists(start) ? start : known.Home));
        return dialog;
    }

    private static async Task<string?> LocalPathAsync(Func<Task<Gio.File?>> show)
    {
        Gio.File? file;
        try
        {
            file = await show();
        }
        catch (GLib.GException error) when (Dismissed(error))
        {
            return null;
        }
        catch (GLib.GException error)
        {
            Log.Warn($"the file chooser failed: {error.Message}");
            throw new IOException(error.Message, error);
        }

        if (file is null) return null;
        return NativePath.Of(file) ?? throw new IOException(file.GetUri());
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
            if (!Dismissed(error))
            {
                Log.Warn($"the file chooser failed: {error.Message}");
            }

            return null;
        }
    }

    private static bool Dismissed(GLib.GException error) => error.Matches(Gtk.DialogError.Dismissed) || error.Matches(Gtk.DialogError.Cancelled);
}
