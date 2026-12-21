namespace FutoBackups.Linux.Cli.Syntax;

internal static partial class Verbs
{
    public const string TerminalType = "TERM";
    public const string Dumb = "dumb";
    public const string Executable = "futo-backups-cli";
    public const string Version = "version";
    public const string Status = "status";
    public const string Dashboard = "dashboard";
    public const string Tui = "tui";
    public const string StartService = "--start-service";
    public const string Cancel = "cancel";
    public const string Follow = "--follow";
    public const string Detach = "--detach";
    public const string Daemon = "daemon";
    public const string ControlBusy = "busy";
    public const string Doctor = "doctor";
    public const string Setup = "setup";

    public const string Login = "login";
    public const string Logout = "logout";
    public const string AcceptTelemetry = "--accept-telemetry";
    public const string DeviceName = "--device-name";
    public const string ServerOption = "--server";
    public const string ImportKey = "--import-key-file";
    public const string SaveKey = "--save-key-to";
    public const string Name = "--name";
    public const string Folder = "--folder";
    public const string Exclude = "--exclude";
    public const string NoDefaults = "--no-default-excludes";
    public const string ScheduleOption = "--schedule";
    public const string Retention = "--retention";
    public const string StandardInput = "-";
    public const string PathValue = "PATH";
    public const string UrlValue = "URL";
    public const string PatternValue = "PATTERN";
    public const string ScheduleValue = "SPEC";
    public const string PresetValue = "PRESET";
    public const string Event = "event";
    public const string Url = "url";
    public const string SignedIn = "signedIn";
    public const string BackupField = "backup";
    public const string Ignored = "ignored";
    public const string InputNeeded = "input-needed";
    public const string Busy = "busy";
    public const string Storage = "storage";
    public const string Cancelled = "cancelled";
    public const string NotSetUp = "not-set-up";
    public const string Json = "--json";
    public const string NonInteractive = "--non-interactive";
    public const string Yes = "--yes";
    public const string Backup = "--backup";
    public const string ShortBackup = "-b";
    public const string Wait = "--wait";
    public const string VersionFlag = "--version";
    public const string Help = "--help";
    public const string ShortHelp = "-h";
    public const string Check = "--check";
    public const string EndFlags = "--";
    public const string BackupName = "NAME";
    public const string WaitSeconds = "SECONDS";
    public const char FlagPrefix = '-';
    public const char FlagAssignment = '=';

    public const string Active = "active";
    public const string Inactive = "inactive";
    public const string Unknown = "unknown";
    public const string Missing = "missing";
    public const string Ready = "ready";
    public const string TooOld = "too-old";
    public const string Ok = "ok";
    public const string Warning = "warning";
    public const string Failed = "failed";
    public const string Skipped = "skipped";

    public const string Result = "result";
    public const string Error = "error";
    public const string Code = "code";
    public const string Message = "message";
    public const string SetUp = "setUp";
    public const string Hint = "hint";
    public const string Checks = "checks";
    public const string Id = "id";
    public const string Helper = "helper";
    public const string Protocol = "protocol";
    public const string Service = "service";
    public const string Server = "server";
    public const string Clock = "clock";
    public const string Secrets = "secrets";
    public const string RootRequired = "root-required";
    public const string Usage = "usage";

    public static IReadOnlyList<string> Commands => [Version, Status, Dashboard, Tui, Doctor, Setup, Login, Logout, Daemon, Cancel, .. Operations];

    public static bool IsSetupOption(string flag) => flag is AcceptTelemetry or Name or ImportKey or SaveKey or Folder
        or Exclude or NoDefaults or ScheduleOption or Retention;

    public static bool IsLoginOption(string flag) => flag is DeviceName or ServerOption;
}
