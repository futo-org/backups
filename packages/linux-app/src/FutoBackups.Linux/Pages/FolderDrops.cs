using System.Runtime.InteropServices;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Pages;

public static partial class FolderDrops
{
    public static IReadOnlyList<string> Candidates(IEnumerable<Gio.File> files, string? runtimeDirectory)
    {
        var paths = new List<string>();
        foreach (var file in files)
        {
            if (file.IsNative() && NativePath.Of(file, runtimeDirectory) is { } path && !paths.Contains(path, StringComparer.Ordinal))
            {
                paths.Add(path);
            }
        }

        return paths;
    }

    public static IReadOnlyList<Gio.File> Files(GObject.Value value)
    {
        var fileList = value.GetBoxed();
        if (fileList == 0) return [];
        var list = FileListFiles(fileList);
        var files = new List<Gio.File>();
        try
        {
            for (var node = list; node != 0; node = Marshal.ReadIntPtr(node, IntPtr.Size))
            {
                if (Marshal.ReadIntPtr(node) is var file && file != 0)
                {
                    files.Add(Gio.FileHelper.NewFromPointer(file, false));
                }
            }
        }
        finally
        {
            FreeList(list);
        }

        return files;
    }

    [LibraryImport("libgtk-4.so.1", EntryPoint = "gdk_file_list_get_files")]
    private static partial nint FileListFiles(nint fileList);

    [LibraryImport("libglib-2.0.so.0", EntryPoint = "g_slist_free")]
    private static partial void FreeList(nint list);
}
