namespace FutoBackups.Linux.Cli;

internal static class CliConstants
{
    public const uint RootUserId = 0;
    public const string HostApp = "linux-cli";
    public const string StateDirectory = "/var/lib/futo-backups/service";
    public const string CacheDirectory = "/var/cache/futo-backups";
    public const string RuntimeDirectory = "/run/futo-backups";
    public const string MachineFileName = "machine.json";
    public const string PrivateDirectoryName = "private";
    public const string ServiceUnit = "futo-backups.service";
    public const string Systemctl = "/usr/bin/systemctl";
    public const string Timedatectl = "/usr/bin/timedatectl";
    public const int ProcessSucceeded = 0;
    public const int UnitNotActive = 3;
    public const int UnitNotFound = 4;
    public const UnixFileMode PrivateFileMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    public const UnixFileMode SharedFileMode = PrivateFileMode | UnixFileMode.GroupRead | UnixFileMode.OtherRead;
    public const UnixFileMode PrivateDirectoryMode = PrivateFileMode | UnixFileMode.UserExecute;

    public static readonly TimeSpan TickInterval = TimeSpan.FromSeconds(60);
    public static readonly TimeSpan ShutdownBudget = TimeSpan.FromSeconds(80);
    public static readonly TimeSpan LockPoll = TimeSpan.FromSeconds(2);
    public static readonly TimeSpan DiagnosticTimeout = TimeSpan.FromSeconds(8);
    public static IReadOnlyList<string> EnableServiceArguments { get; } = ["enable", "--now", ServiceUnit];
    public static IReadOnlyList<string> ServiceArguments { get; } = ["is-active", ServiceUnit];
    public static IReadOnlyList<string> ClockArguments { get; } = ["show", "--property=NTPSynchronized", "--value"];
    public const string Synchronized = "yes";
    public const string Unsynchronized = "no";
}
