using FutoBackups.Core.Engine;
using FutoBackups.Linux.Platform.Helper;

namespace FutoBackups.Linux.Debug;

public enum MockHelper
{
    Missing,
    Outdated,
    Unsupported,
    Ready,
}

public sealed class MockDiskSnapshots(string home) : IDiskSnapshotBackups, ISkippedMounts
{
    public const string ProjectPrefix = "Project ";

    public MockHelper Helper { get; set; } = MockHelper.Missing;

    public bool HasMounts { get; set; }

    public int MostDirectories => SnapshotHelper.MaxDirectoriesPerBackup;

    public Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation) => Helper switch
    {
        MockHelper.Unsupported when folders.Count == 0 => Task.FromResult<IReadOnlyList<DiskSnapshotProbe>>([]),
        MockHelper.Missing => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "mock: no helper"),
        MockHelper.Outdated => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperOutdated, "mock: helper 0.0.1"),
        MockHelper.Unsupported => throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.Unsupported, "mock: kernel too old"),
        _ => Task.FromResult<IReadOnlyList<DiskSnapshotProbe>>(folders.Select(Probe).ToList()),
    };

    public Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation) =>
        throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, "mock: the mock engine backs up by itself");

    public Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation) =>
        Task.FromResult<IReadOnlyList<DiskSnapshotUnit>>(folders.SelectMany(Mounts).ToList());

    private DiskSnapshotProbe Probe(string folder) => Path.GetFileName(folder.TrimEnd('/')) switch
    {
        "Documents" => new(Unit(folder, "btrfs", DiskSnapshotSource.Snapshot), [.. Mounts(folder), Unit(Path.Combine(folder, "games"), "ext4", DiskSnapshotSource.Live, "no-snapshots", "ext4 has no disk snapshots")]),
        "Desktop" => new(Unit(folder, "btrfs", DiskSnapshotSource.Snapshot), []),
        "Pictures" => new(Unit(folder, "zfs", DiskSnapshotSource.Snapshot), []),
        "Music" => new(Unit(folder, "xfs", DiskSnapshotSource.Live, "pool-full", "thin pool vg0/pool is 85% full"), []),
        "Downloads" => new(Unit(folder, "nfs4", DiskSnapshotSource.Live, DiskSnapshotReasons.Network, "network filesystem"), []),
        var name when name.StartsWith(ProjectPrefix, StringComparison.Ordinal) => new(Unit(folder, "btrfs", DiskSnapshotSource.Snapshot), []),
        _ => new(Unit(folder, "ext4", DiskSnapshotSource.Live, "no-snapshots", "ext4 has no disk snapshots"), []),
    };

    private List<DiskSnapshotUnit> Mounts(string folder)
    {
        var documents = Path.Combine(home, "Documents");
        if (!HasMounts || folder.TrimEnd('/') != documents) return [];
        return
        [
            Unit(Path.Combine(documents, "nas"), "nfs4", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Network, "network filesystem"),
            Unit(Path.Combine(documents, "drive"), "fuse.rclone", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse, "FUSE filesystem"),
        ];
    }

    private static DiskSnapshotUnit Unit(string path, string filesystem, DiskSnapshotSource source, string reason = "", string detail = "") => new(path, filesystem, source, reason, detail);
}
