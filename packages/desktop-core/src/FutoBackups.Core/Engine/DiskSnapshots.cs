using System.Globalization;

using FutoBackups.Core.Restic;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Engine;

public interface IDiskSnapshotBackups
{
    int MostDirectories { get; }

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
    Action OnCleanupStarted)
{
    public CancellationToken Kill { get; init; }
}

public sealed record DiskSnapshotRun(int ExitCode, IReadOnlyList<DiskSnapshotUnit> Folders, IReadOnlyList<DiskSnapshotUnit> Nested)
{
    public bool CleanupPending { get; init; }
}

public sealed class DiskSnapshotsUnavailableException(string code, string message, Exception? innerException = null) : Exception(message, innerException)
{
    public string Code { get; } = code;
}

public sealed class DiskSnapshotBackupRefusedException(string message, bool isBusy = false) : Exception(message)
{
    public bool IsBusy { get; } = isBusy;
}

public sealed class DiskSnapshotBackupLostException(string message, Exception? innerException = null) : Exception(message, innerException);

public static class DiskSnapshotCapacity
{
    public const int Writable = 2;

    public static int MostFolders(IDiskSnapshotBackups backups)
    {
        ArgumentNullException.ThrowIfNull(backups);
        return backups.MostDirectories - Writable;
    }
}

public static class DiskSnapshotTags
{
    public const string Full = "disk-snapshot";

    public const string Partial = "disk-snapshot-partial";
}

public interface ISkippedMounts
{
    Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation);
}

public sealed class NoSkippedMounts : ISkippedMounts
{
    public Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation) => Task.FromResult<IReadOnlyList<DiskSnapshotUnit>>([]);
}

public static class DiskSnapshotReasons
{
    public const string NoSnapshots = "no-snapshots";

    public const string Error = "error";

    public const string Network = "network";

    public const string Fuse = "fuse";

    public static string SkippedText(string reason) => reason switch
    {
        Network => Text.FolderSnapshotSkipped,
        Fuse => Text.FolderSnapshotSkippedFuse,
        _ => Text.FolderSnapshotSkippedUnread,
    };

    public static bool IsSkippedEveryRun(string reason) => reason is Network or Fuse;

    public static string WarningText(string reason) => reason switch
    {
        Network => Text.WarningSkippedNetwork,
        Fuse => Text.WarningSkippedFuse,
        _ => Text.WarningSkippedUnread,
    };

    public static string SkippedMessage(DiskSnapshotUnit unit)
    {
        ArgumentNullException.ThrowIfNull(unit);
        return string.Format(CultureInfo.CurrentCulture, SkippedText(unit.Reason), unit.Path);
    }

    public static BackupWarning Warning(DiskSnapshotUnit unit)
    {
        ArgumentNullException.ThrowIfNull(unit);
        return new BackupWarning(unit.Path, WarningText(unit.Reason));
    }
}

public static class DiskSnapshotFailures
{
    public const string HelperMissing = "helper-missing";

    public const string HelperOutdated = "helper-outdated";

    public const string Unsupported = "unsupported";

    public const string NotAllowed = "not-allowed";

    public const string CreateFailed = "create-failed";

    public const string WritableSkipped = "writable-skipped";

    public const string TooManyFolders = "too-many-folders";

    public const string ExcludesTooLong = "excludes-too-long";

    internal static string LostSnapshotsText(IEnumerable<(string Path, string? Detail)> lost)
    {
        var units = lost.Select(unit => string.IsNullOrWhiteSpace(unit.Detail)
            ? unit.Path
            : string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotUnitProblem, unit.Path, unit.Detail));
        return string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsPartiallyUnavailable, string.Join(" · ", units));
    }

    internal static string NoSnapshotText(IEnumerable<DiskSnapshotUnit> folders)
    {
        var details = folders.Select(unit => unit.Detail).Where(detail => !string.IsNullOrWhiteSpace(detail)).Distinct(StringComparer.Ordinal).ToList();
        return details.Count == 0 ? Text.DiskSnapshotsUnavailable : Text.DiskSnapshotsUnavailable + " " + string.Join(" · ", details);
    }

    public static string ReadLiveText(string code, string detail) => code switch
    {
        HelperMissing => Text.DiskSnapshotHelperMissing,
        HelperOutdated => Text.DiskSnapshotHelperOutdated,
        Unsupported => Text.DiskSnapshotUnsupported,
        TooManyFolders => string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTooManyFolders, detail),
        _ => string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, detail),
    };
}
