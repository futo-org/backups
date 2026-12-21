namespace FutoBackups.Linux.Platform.Helper;

public sealed record BackupRequest(
    IReadOnlyList<string> Folders,
    IReadOnlyList<string> Writable,
    IReadOnlyList<string> Arguments,
    IReadOnlyDictionary<string, string> Environment,
    Action<string> OnStdoutLine,
    Action<string> OnStderrLine,
    bool AllowInteractiveAuthorization = false)
{
    public CancellationToken Kill { get; init; }
}

public sealed record HelperBackup(string Job, Task<HelperBackupResult> Completion, Task OutputEnded);

public sealed record HelperBackupResult(int ExitCode, IReadOnlyList<FolderOutcome> Folders, HelperCleanup? Cleanup = null);

public sealed record HelperCleanup(string Status, IReadOnlyList<HelperCleanupUnit> Units);

public sealed record HelperCleanupUnit(string Path, string Reason);

public sealed record FolderOutcome(string Path, string Source, string Reason, string Filesystem, string Detail, bool Nested);
