using System.Globalization;
using System.Text;

namespace FutoBackups.Linux.Platform.Mounts;

public enum MountKind
{
    Local,
    Network,
    Fuse,
}

public sealed record MountEntry(int Id, int ParentId, string MountPoint, string Filesystem)
{
    public MountKind Kind => MountTable.KindOf(Filesystem);
}

internal sealed record MountDetails(MountEntry Entry, string Source, string MountOptions, string SuperOptions);

public static class MountTable
{
    private static readonly HashSet<string> NetworkFilesystems = new(StringComparer.Ordinal)
    {
        "nfs", "nfs4", "cifs", "smb3", "smbfs", "ceph", "9p", "afs", "ncpfs", "glusterfs", "lustre", "virtiofs", "gfs2", "ocfs2", "coda",
    };

    private static readonly UTF8Encoding Strict = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    public static MountKind KindOf(string filesystem) =>
        filesystem is "fuse" or "fuseblk" || filesystem.StartsWith("fuse.", StringComparison.Ordinal) ? MountKind.Fuse
        : NetworkFilesystems.Contains(filesystem) ? MountKind.Network
        : MountKind.Local;

    public static IReadOnlyList<MountEntry> Parse(string mountInfo)
    {
        ArgumentNullException.ThrowIfNull(mountInfo);
        return Parse(Encoding.UTF8.GetBytes(mountInfo));
    }

    public static IReadOnlyList<MountEntry> Parse(byte[] mountInfo) =>
        Read(mountInfo, static (entry, _, _) => entry);

    internal static IReadOnlyList<MountDetails> ParseDetails(byte[] mountInfo) =>
        Read(mountInfo, static (entry, fields, separator) => new MountDetails(entry,
            Field(fields, separator + 2), Field(fields, 5), Field(fields, separator + 3)));

    private static string Field(List<byte[]> fields, int index) =>
        index < fields.Count ? Unescape(fields[index]) ?? string.Empty : string.Empty;

    private static List<T> Read<T>(byte[] mountInfo, Func<MountEntry, List<byte[]>, int, T> create)
    {
        ArgumentNullException.ThrowIfNull(mountInfo);
        var entries = new List<T>();
        foreach (var line in Split(mountInfo, (byte)'\n'))
        {
            var fields = Split(line, (byte)' ');
            var separator = fields.Count > 7 ? fields.FindIndex(6, field => field is [(byte)'-']) : -1;
            if (separator < 0 || separator + 1 >= fields.Count) continue;
            if (!int.TryParse(Encoding.ASCII.GetString(fields[0]), NumberStyles.None, CultureInfo.InvariantCulture, out var id)
                || !int.TryParse(Encoding.ASCII.GetString(fields[1]), NumberStyles.None, CultureInfo.InvariantCulture, out var parent)) continue;
            if (Unescape(fields[4]) is not { } mountPoint || Unescape(fields[separator + 1]) is not { } filesystem) continue;
            entries.Add(create(new MountEntry(id, parent, mountPoint, filesystem), fields, separator));
        }

        return entries;
    }

    public static string? Unescape(byte[] field)
    {
        ArgumentNullException.ThrowIfNull(field);
        var bytes = new List<byte>(field.Length);
        for (var index = 0; index < field.Length; index++)
        {
            if (field[index] == '\\' && index + 3 < field.Length && IsOctal(field[index + 1]) && IsOctal(field[index + 2]) && IsOctal(field[index + 3]))
            {
                bytes.Add((byte)(((field[index + 1] - '0') << 6) | ((field[index + 2] - '0') << 3) | (field[index + 3] - '0')));
                index += 3;
            }
            else
            {
                bytes.Add(field[index]);
            }
        }

        try
        {
            return Strict.GetString(bytes.ToArray());
        }
        catch (DecoderFallbackException)
        {
            return null;
        }
    }

    public static IReadOnlyList<MountEntry> Visible(IReadOnlyList<MountEntry> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        var byId = new Dictionary<int, MountEntry>();
        foreach (var entry in entries)
        {
            byId[entry.Id] = entry;
        }

        var children = entries.Where(entry => entry.ParentId != entry.Id && byId.ContainsKey(entry.ParentId)).ToLookup(entry => entry.ParentId);
        var reachable = new Dictionary<int, bool>();
        bool Covers(MountEntry other, MountEntry entry) =>
            other.Id != entry.Id && (IsStrictlyUnder(other.MountPoint, entry.MountPoint) || (SamePath(other.MountPoint, entry.MountPoint) && other.Id > entry.Id));
        bool Reachable(MountEntry entry)
        {
            if (reachable.TryGetValue(entry.Id, out var known)) return known;
            reachable[entry.Id] = false;
            var reached = entry.ParentId == entry.Id || !byId.TryGetValue(entry.ParentId, out var parent)
                || (Reachable(parent) && !children[parent.Id].Any(sibling => Covers(sibling, entry)));
            reachable[entry.Id] = reached;
            return reached;
        }

        return entries.Where(entry => Reachable(entry) && !children[entry.Id].Any(child => SamePath(child.MountPoint, entry.MountPoint))).ToList();
    }

    public static bool IsStrictlyUnder(string ancestor, string path)
    {
        ArgumentNullException.ThrowIfNull(ancestor);
        ArgumentNullException.ThrowIfNull(path);
        var prefix = ancestor.TrimEnd('/') + "/";
        return path.Length > prefix.Length && path.StartsWith(prefix, StringComparison.Ordinal);
    }

    public static bool IsSameOrUnder(string ancestor, string path) => SamePath(ancestor, path) || IsStrictlyUnder(ancestor, path);

    private static bool SamePath(string first, string second) => first.TrimEnd('/') == second.TrimEnd('/');

    private static List<byte[]> Split(byte[] bytes, byte separator)
    {
        var parts = new List<byte[]>();
        var start = 0;
        for (var index = 0; index <= bytes.Length; index++)
        {
            if (index < bytes.Length && bytes[index] != separator) continue;
            parts.Add(bytes[start..index]);
            start = index + 1;
        }

        return parts;
    }

    private static bool IsOctal(byte value) => value is >= (byte)'0' and <= (byte)'7';
}
