using System.Runtime.InteropServices;

namespace FutoBackups.Linux.Platform;

public static partial class NativePath
{
    private const int MostLinksFollowed = 40;

    public static string? Of(Gio.File? file) => Of(file, Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"));

    public static string? Of(Gio.File? file, string? runtimeDirectory) =>
        file?.GetPath() is { Length: > 0 } path && !InPortal(path, runtimeDirectory) ? path : null;

    public static IReadOnlyList<string> Folders(IEnumerable<string> paths, string? runtimeDirectory)
    {
        var folders = new List<string>();
        foreach (var path in paths)
        {
            if (Folder(path, runtimeDirectory) is { } folder && !folders.Contains(folder, StringComparer.Ordinal))
            {
                folders.Add(folder);
            }
        }

        return folders;
    }

    // restic matches exclusions against the paths it walks from each backed-up folder, so a path picked through a link
    // is spelled from every folder whose real location holds it.
    public static IReadOnlyList<string> InFolders(string path, IEnumerable<string> folders)
    {
        if (Path.GetDirectoryName(path) is not { } parent || RealPath(parent) is not { } realParent) return [path];
        var entry = Path.Join(realParent, Path.GetFileName(path));
        var spellings = new List<string>();
        foreach (var folder in folders)
        {
            if (RealPath(folder) is not { } real) continue;
            var inside = real.TrimEnd('/') + "/";
            var spelling = entry == real ? folder : entry.StartsWith(inside, StringComparison.Ordinal) ? Path.Join(folder, entry[inside.Length..]) : null;
            if (spelling is not null && !spellings.Contains(spelling, StringComparer.Ordinal))
            {
                spellings.Add(spelling);
            }
        }

        return spellings.Count > 0 ? spellings : [path];
    }

    // restic archives a root that is a symbolic link as the link alone, so a link at the end of the path is followed first.
    private static string? Folder(string path, string? runtimeDirectory)
    {
        try
        {
            return FinalTarget(path) is { } real && Directory.Exists(real) && !ReachesPortal(real, runtimeDirectory) ? real : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static string? FinalTarget(string path)
    {
        var current = Path.TrimEndingDirectorySeparator(path);
        for (var followed = 0; new FileInfo(current).LinkTarget is { } target; followed++)
        {
            if (followed == MostLinksFollowed || Followed(current, target) is not { } next) return null;
            current = next;
        }

        return current;
    }

    // A ".." after a linked folder climbs out of that link's target, so the tidied path is kept only when it is the same folder.
    private static string? Followed(string link, string target)
    {
        var joined = Path.TrimEndingDirectorySeparator(Path.Combine(Path.GetDirectoryName(link) ?? "/", target));
        if (RealPath(joined) is not { } real) return null;
        var tidied = Path.GetFullPath(joined);
        return RealPath(tidied) == real ? tidied : real;
    }

    internal static string? RealPath(string path)
    {
        var resolved = RealPath(path, 0);
        if (resolved == 0) return null;
        try
        {
            return Marshal.PtrToStringUTF8(resolved);
        }
        finally
        {
            Free(resolved);
        }
    }

    private static bool ReachesPortal(string folder, string? runtimeDirectory) =>
        InPortal(folder, runtimeDirectory) || (runtimeDirectory is { Length: > 0 } runtime && RealPath(folder) is { } real && InPortal(real, RealPath(runtime) ?? runtime));

    private static bool InPortal(string path, string? runtimeDirectory) =>
        runtimeDirectory is { Length: > 0 } runtime && path.StartsWith(Path.Combine(runtime, "doc") + "/", StringComparison.Ordinal);

    [LibraryImport("libc", EntryPoint = "realpath", StringMarshalling = StringMarshalling.Utf8)]
    private static partial nint RealPath(string path, nint resolved);

    [LibraryImport("libc", EntryPoint = "free")]
    private static partial void Free(nint pointer);
}
