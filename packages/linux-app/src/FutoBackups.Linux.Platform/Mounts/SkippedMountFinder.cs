using System.Text;

using FutoBackups.Core.Engine;

namespace FutoBackups.Linux.Platform.Mounts;

public sealed class SkippedMountFinder(Func<byte[]> readMountInfo, Func<string, string?> readLink) : ISkippedMounts
{
    private const int MostLinksFollowed = 40;

    public const string MountInfo = "/proc/self/mountinfo";

    public SkippedMountFinder()
        : this(() => File.ReadAllBytes(MountInfo), path => new FileInfo(path).LinkTarget)
    {
    }

    public SkippedMountFinder(string mountInfo, Func<string, string?> readLink)
        : this(() => Encoding.UTF8.GetBytes(mountInfo), readLink)
    {
    }

    public Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation) =>
        Task.Run(() => Find(folders, cancellation), cancellation).WaitAsync(cancellation);

    public IReadOnlyList<DiskSnapshotUnit> Find(IReadOnlyList<string> folders, CancellationToken cancellation = default)
    {
        ArgumentNullException.ThrowIfNull(folders);
        byte[] table;
        try
        {
            table = readMountInfo();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return [];
        }

        var visible = MountTable.Visible(MountTable.Parse(table)).OrderByDescending(mount => mount.MountPoint.Length).ToList();
        var remote = visible.Where(mount => mount.Kind != MountKind.Local).OrderBy(mount => mount.MountPoint.Length).ToList();
        var units = new List<DiskSnapshotUnit>();
        if (remote.Count == 0) return units;
        foreach (var folder in folders)
        {
            cancellation.ThrowIfCancellationRequested();
            var spelled = folder.TrimEnd('/');
            if (Resolve(spelled, visible) is not { } real) continue;
            var inFolder = new List<string>();
            foreach (var mount in remote.Where(mount => MountTable.IsStrictlyUnder(real, mount.MountPoint)))
            {
                var path = spelled + mount.MountPoint[real.Length..];
                if (inFolder.Any(outer => MountTable.IsStrictlyUnder(outer, path))) continue;
                inFolder.Add(path);
                if (units.Any(unit => unit.Path == path)) continue;
                units.Add(new DiskSnapshotUnit(path, mount.Filesystem, DiskSnapshotSource.Skipped, mount.Kind == MountKind.Network ? DiskSnapshotReasons.Network : DiskSnapshotReasons.Fuse));
            }
        }

        return units;
    }

    private string? Resolve(string folder, List<MountEntry> visible)
    {
        var parts = new LinkedList<string>(Parts(folder));
        var resolved = string.Empty;
        var links = 0;
        while (parts.First is { } next)
        {
            parts.RemoveFirst();
            if (next.Value == ".") continue;
            if (next.Value == "..")
            {
                resolved = resolved[..Math.Max(0, resolved.LastIndexOf('/'))];
                continue;
            }

            var candidate = resolved + "/" + next.Value;
            var mount = visible.Find(mount => MountTable.IsSameOrUnder(mount.MountPoint, candidate));
            if (mount?.Kind is MountKind.Network or MountKind.Fuse || readLink(candidate) is not { } target)
            {
                resolved = candidate;
                continue;
            }

            if (++links > MostLinksFollowed) return null;
            if (target.StartsWith('/')) resolved = string.Empty;
            foreach (var part in Parts(target).Reverse())
            {
                parts.AddFirst(part);
            }
        }

        return resolved;
    }

    private static string[] Parts(string path) => path.Split('/', StringSplitOptions.RemoveEmptyEntries);
}
