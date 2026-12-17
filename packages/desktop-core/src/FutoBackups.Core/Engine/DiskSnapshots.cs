namespace FutoBackups.Core.Engine;

public interface IDiskSnapshotBackups
{
    Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation);

    Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation);
}

public enum DiskSnapshotSource
{
    Snapshot,
    Live,
    Skipped,
}

public sealed record DiskSnapshotUnit(string Path, string Filesystem, DiskSnapshotSource Source, string Reason = "", string Detail = "");

public sealed record DiskSnapshotProbe(DiskSnapshotUnit Folder, IReadOnlyList<DiskSnapshotUnit> Nested);

public sealed record DiskSnapshotRequest(
    IReadOnlyList<string> Folders,
    IReadOnlyList<string> Writable,
    IReadOnlyList<string> Arguments,
    IReadOnlyDictionary<string, string> Environment,
    Action<string> OnStdoutLine,
    Action<string> OnStderrLine,
    Action OnCleanupStarted);

public sealed record DiskSnapshotRun(int ExitCode, IReadOnlyList<DiskSnapshotUnit> Folders, IReadOnlyList<DiskSnapshotUnit> Nested);

public sealed class DiskSnapshotsUnavailableException(string code, string message, Exception? innerException = null) : Exception(message, innerException)
{
    public string Code { get; } = code;
}

public sealed class DiskSnapshotBackupRefusedException(string message, bool isBusy = false) : Exception(message)
{
    public bool IsBusy { get; } = isBusy;
}

public sealed class DiskSnapshotBackupLostException(string message, Exception? innerException = null) : Exception(message, innerException);

public static class DiskSnapshotTags
{
    public const string Full = "disk-snapshot";

    public const string Partial = "disk-snapshot-partial";
}

public static class DiskSnapshotReasons
{
    public const string Network = "network";

    public const string Fuse = "fuse";
}
