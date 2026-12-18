namespace FutoBackups.Linux.Cli.Syntax;

internal static class Verbs
{
    public const string Executable = "futo-backups-cli";
    public const string Version = "version";
    public const string Status = "status";
    public const string Doctor = "doctor";
    public const string Setup = "setup";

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

    public static IReadOnlyList<string> Commands { get; } = [Version, Status, Doctor];
}
