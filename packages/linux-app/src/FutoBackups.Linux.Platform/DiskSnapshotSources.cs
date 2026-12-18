using FutoBackups.Core.Engine;

namespace FutoBackups.Linux.Platform;

public sealed record DiskSnapshotSources(IDiskSnapshotBackups Snapshots, ISkippedMounts Mounts);
