using System.Runtime.InteropServices;

using FutoBackups.Linux.Platform.Mounts;

namespace FutoBackups.Linux.Platform;

internal static partial class StateFolderExclusions
{
    private const int CurrentDirectory = -100;
    private const uint MountIdMask = 0x1000;

    private sealed record Mount(ulong Id, string Device, string Root, string Path);

    public static IReadOnlyList<string> Paths(string state, IReadOnlyList<string> folders, IEnumerable<string>? mountInfo = null)
    {
        var excluded = new HashSet<string>(StringComparer.Ordinal) { state };
        var resolved = NativePath.RealPath(state);
        if (resolved is null)
        {
            if (Path.GetDirectoryName(state) is not { } parent || NativePath.RealPath(parent) is not { } realParent) return [.. excluded];
            resolved = Path.Join(realParent, Path.GetFileName(state));
        }

        var aliases = Aliases(resolved, mountInfo ?? File.ReadLines("/proc/self/mountinfo"))
            .Append(resolved).Distinct(StringComparer.Ordinal).ToList();
        excluded.UnionWith(aliases);
        foreach (var folder in folders)
        {
            if (NativePath.RealPath(folder) is not { } realFolder) continue;
            foreach (var alias in aliases)
            {
                if (RelativeTo(alias, realFolder) is { } belowFolder)
                {
                    excluded.Add(Path.Join(folder, belowFolder));
                }
                else if (RelativeTo(realFolder, alias) is not null)
                {
                    excluded.Add(folder);
                }
            }
        }

        return [.. excluded];
    }

    private static IEnumerable<string> Aliases(string state, IEnumerable<string> mountInfo)
    {
        var rows = mountInfo.ToList();
        var visible = MountTable.Visible(MountTable.Parse(string.Join('\n', rows))).Select(mount => (ulong)mount.Id).ToHashSet();
        var mounts = rows.Select(ParseMount).OfType<Mount>().Where(mount => visible.Contains(mount.Id)).OrderByDescending(mount => mount.Path.Length).ToList();
        Mount? Containing(string path) => mounts.Find(mount => RelativeTo(path, mount.Path) is not null);

        var mountId = MountId(state);
        var containing = mounts.Find(mount => mount.Id == mountId) ?? Containing(state);
        if (containing is null || RelativeTo(state, containing.Path) is not { } relativeState) yield break;

        var locations = mounts.Where(mount => RelativeTo(mount.Path, state) is not null)
            .Select(mount => (mount.Device, mount.Root))
            .Append((containing.Device, Root: Path.Join(containing.Root, relativeState)));
        var mountsByDevice = mounts.ToLookup(mount => mount.Device, StringComparer.Ordinal);
        foreach (var location in locations)
        {
            foreach (var mount in mountsByDevice[location.Device])
            {
                if (RelativeTo(location.Root, mount.Root) is { } belowMount)
                {
                    var alias = Path.Join(mount.Path, belowMount);
                    if (Containing(alias)?.Id == mount.Id) yield return alias;
                }
                else if (RelativeTo(mount.Root, location.Root) is not null)
                {
                    yield return mount.Path;
                }
            }
        }
    }

    private static Mount? ParseMount(string line)
    {
        var fields = line.Split(' ', 6);
        if (fields.Length < 6 || !ulong.TryParse(fields[0], System.Globalization.CultureInfo.InvariantCulture, out var id)) return null;
        return new(id, fields[2], Unescape(fields[3]), Unescape(fields[4]));
    }

    private static string Unescape(string path) => path
        .Replace(@"\040", " ", StringComparison.Ordinal)
        .Replace(@"\011", "\t", StringComparison.Ordinal)
        .Replace(@"\012", "\n", StringComparison.Ordinal)
        .Replace(@"\134", "\\", StringComparison.Ordinal);

    private static string? RelativeTo(string path, string directory)
    {
        if (path == directory) return string.Empty;
        var prefix = directory == "/" ? directory : directory + "/";
        return path.StartsWith(prefix, StringComparison.Ordinal) ? path[prefix.Length..] : null;
    }

    private static ulong? MountId(string path) =>
        Statx(CurrentDirectory, path, 0, MountIdMask, out var status) == 0 && (status.Mask & MountIdMask) != 0 ? status.MountId : null;

    [StructLayout(LayoutKind.Explicit, Size = 256)]
    private struct FileStatus
    {
        [FieldOffset(0)]
        public uint Mask;

        [FieldOffset(144)]
        public ulong MountId;
    }

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Statx(int directory, string path, int flags, uint mask, out FileStatus status);
}
