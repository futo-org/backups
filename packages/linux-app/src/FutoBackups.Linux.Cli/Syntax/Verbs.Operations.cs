namespace FutoBackups.Linux.Cli.Syntax;

internal static partial class Verbs
{
    public const string Backups = "backups";
    public const string ReadMode = "readMode";
    public const string StoredBytes = "storedBytes";
    public const string Estimated = "estimated";
    public const string SnapshotCount = "snapshotCount";
    public const string BackupList = "list";
    public const string Existing = "--existing";
    public const string All = "--all";
    public const string RunNow = "--run-now";
    public const string BackupNameField = "name";
    public const string RepositoryId = "repositoryId";
    public const string RepositoryValue = "ID";
    public const string NextRun = "nextRun";
    public const string LastRun = "lastRun";
    public const string Overdue = "overdue";
    public const string Activity = "activity";
    public const string WaitingFor = "waitingFor";
    public const string SignedOut = "signed-out";
    public const string Attention = "needs-attention";
    public const string Running = "running";
    public const string Run = "run";
    public const string Snapshots = "snapshots";
    public const string List = "ls";
    public const string Restore = "restore";
    public const string History = "history";
    public const string Schedule = "schedule";
    public const string Pause = "pause";
    public const string Resume = "resume";
    public const string Folders = "folders";
    public const string Excludes = "excludes";
    public const string RetentionCommand = "retention";
    public const string Key = "key";
    public const string Settings = "settings";
    public const string Support = "support";
    public const string SpeedTest = "speed-test";

    public const string Add = "add";
    public const string Remove = "remove";
    public const string Reset = "reset";
    public const string Show = "show";
    public const string Verify = "verify";
    public const string Logs = "logs";
    public const string On = "on";
    public const string Off = "off";
    public const string Auto = "auto";
    public const string Throttle = "throttle";
    public const string UploadConnections = "upload-connections";
    public const string ReadConcurrency = "read-concurrency";
    public const string DiskSnapshots = "disk-snapshots";
    public const string Latest = "latest";
    public const string NotFound = "not-found";

    public const string Target = "--target";
    public const string PathOption = "--path";
    public const string Limit = "--limit";
    public const string QuietHours = "--quiet-hours";
    public const string Runs = "--runs";
    public const string Share = "--share-with-futo";
    public const string IncludePaths = "--include-paths";
    public const string Image = "--image";
    public const string Theme = "--theme";
    public const string Dark = "dark";
    public const string Light = "light";
    public const string ThemeValue = "dark|light";

    public const string Phase = "phase";
    public const string Percent = "percent";
    public const string Kind = "kind";
    public const string StartedAt = "startedAt";
    public const string FinishedAt = "finishedAt";
    public const string Restored = "restored";
    public const string StoppedEarly = "stoppedEarly";
    public const string Complete = "complete";
    public const string Warn = "warn";
    public const string Incomplete = "incomplete";
    public const string Time = "time";
    public const string Host = "host";
    public const string Paths = "paths";
    public const string Bytes = "bytes";
    public const string Modified = "modified";
    public const string Paused = "paused";
    public const string Preset = "preset";
    public const string Summary = "summary";
    public const string WriteOnce = "writeOnce";
    public const string BytesPerSecond = "bytesPerSecond";
    public const string RunsRemaining = "runsRemaining";
    public const string Directory = "directory";
    public const string File = "file";
    public const string Symlink = "symlink";
    public const string Other = "other";
    public const string Preparing = "preparing";
    public const string BackingUp = "backing-up";
    public const string Finishing = "finishing";
    public const string RemovingDiskSnapshot = "removing-disk-snapshot";
    public const string Pruning = "pruning";
    public const string Restoring = "restoring";
    public const string Progress = "progress";
    public const string Manual = "manual";
    public const string Hourly = "hourly";
    public const string Custom = "custom";
    public const string PathField = "path";
    public const string QuietHoursField = "quietHours";
    public const string UploadConnectionsField = "uploadConnections";
    public const string ReadConcurrencyField = "readConcurrency";
    public const string DiskSnapshotsField = "diskSnapshots";
    public const string ShareField = "shareWithFuto";
    public const string IncludePathsField = "includePaths";

    public static bool IsOperationValue(string flag) => flag is Target or PathOption or Limit or QuietHours or Runs or Existing or Image or Theme;

    public static bool IsOperationOption(string flag) => IsOperationValue(flag) || flag is Share or IncludePaths or All or RunNow;

    public static IReadOnlyList<string> Operations { get; } =
    [
        BackupField, Backups, Run, Snapshots, List, Restore, History, Schedule, Pause, Resume, Folders, Excludes, RetentionCommand, Settings, SpeedTest, Support, Key,
    ];
}
