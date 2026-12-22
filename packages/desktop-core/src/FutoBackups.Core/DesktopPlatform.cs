using FutoBackups.ResticWrapper;

namespace FutoBackups.Core;

public sealed record DesktopPlatform
{
    private const string LinuxDirectoryName = "futo-backups";

    private static readonly string[] LinuxVariables =
        ["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"];

    public static DesktopPlatform Windows { get; } = new()
    {
        ConnectionType = "windows",
        TelemetryClient = "windows",
        HostApp = "windows",
        PathStyle = PathStyle.Windows,
        DefaultExcludesByVersion =
        [
            [
                @"~\AppData\Local\Temp",
                @"~\AppData\Local\Microsoft\Windows\INetCache",
                @"~\AppData\Local\Microsoft\Windows\Explorer",
                @"~\AppData\Local\Packages\*\LocalCache",
                @"~\AppData\Local\Packages\*\TempState",
                @"~\AppData\Local\Packages\*\AC\INetCache",
                @"~\AppData\Local\CrashDumps",
                @"~\AppData\Local\Docker\wsl",
                @"~\AppData\Local\Packages\CanonicalGroupLimited.*\LocalState\ext4.vhdx",
                @"**\node_modules",
                @"**\$Recycle.Bin",
                @"**\System Volume Information",
                @"**\Thumbs.db",
                @"**\pagefile.sys",
                @"**\hiberfil.sys",
                @"**\swapfile.sys",
            ],
        ],
        ResticFileName = "restic.exe",
        ResticProxyFileName = "restic-proxy.exe",
        ResticVariables = ["SystemRoot", "SystemDrive", "windir", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramData", "PATH", "PATHEXT", "COMPUTERNAME", "USERNAME", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"],
        ResticProxyVariables = ["SystemRoot", "SystemDrive", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "PATH", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"],
        ExcludesCloudFiles = true,
        ConfigDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "FUTO Backups"),
        CacheDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FUTO Backups", "Cache"),
    };

    public static DesktopPlatform Linux { get; } = ForLinux(Environment.GetEnvironmentVariable, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));

    public static DesktopPlatform Current { get; } = OperatingSystem.IsWindows() ? Windows : Linux;

    public required string ConnectionType { get; init; }

    public required string TelemetryClient { get; init; }

    public required string HostApp { get; init; }

    public required PathStyle PathStyle { get; init; }

    public required IReadOnlyList<IReadOnlyList<string>> DefaultExcludesByVersion { get; init; }

    public required string ResticFileName { get; init; }

    public required string ResticProxyFileName { get; init; }

    public required IReadOnlyList<string> ResticVariables { get; init; }

    public required IReadOnlyList<string> ResticProxyVariables { get; init; }

    public required bool ExcludesCloudFiles { get; init; }

    public IReadOnlyList<string> ResticFeatures { get; init; } = [];

    public required string ConfigDirectory { get; init; }

    public required string CacheDirectory { get; init; }

    public int CurrentDefaultExcludesVersion => DefaultExcludesByVersion.Count;

    internal static DesktopPlatform ForLinux(Func<string, string?> variable, string home) => new()
    {
        ConnectionType = "linux",
        TelemetryClient = "linux",
        HostApp = "linux",
        PathStyle = PathStyle.Unix,
        DefaultExcludesByVersion =
        [
            [
                "~/.cache",
                "~/.local/share/Trash",
                "~/.var/app/*/cache",
                "~/.local/share/containers",
                "~/.local/share/flatpak",
                "**/node_modules",
                "**/.snapshots",
                "**/.zfs",
                "**/lost+found",
            ],
        ],
        ResticFileName = "restic",
        ResticProxyFileName = "restic-proxy",
        ResticVariables = LinuxVariables,
        ResticProxyVariables = LinuxVariables,
        ExcludesCloudFiles = false,
        ResticFeatures = ["device-id-for-hardlinks"],
        ConfigDirectory = XdgDirectory(variable("XDG_CONFIG_HOME"), home, ".config"),
        CacheDirectory = XdgDirectory(variable("XDG_CACHE_HOME"), home, ".cache"),
    };

    private static string XdgDirectory(string? configured, string home, string fallback) =>
        PathStyle.Unix.Combine(configured is { Length: > 0 } && configured.StartsWith('/') ? configured : PathStyle.Unix.Combine(home, fallback), LinuxDirectoryName);
}
