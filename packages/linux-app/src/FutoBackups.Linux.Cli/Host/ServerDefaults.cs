using FutoBackups.Core.State;

namespace FutoBackups.Linux.Cli.Host;

internal static class ServerDefaults
{
    public const string Home = "/root";

    public static IReadOnlyList<IReadOnlyList<string>> ExcludesByVersion { get; } =
    [
        [
            "/proc", "/sys", "/dev", "/run", "/tmp", "/var/tmp", "/var/cache", "/var/lib/futo-backups-helper",
            "/swapfile", "/swap.img", "/root/.cache", "/home/*/.cache", "/root/.local/share/Trash",
            "/home/*/.local/share/Trash", "**/lost+found", "**/.snapshots", "**/.zfs", "/snap",
            "/var/lib/docker/overlay2", "/var/lib/docker/buildkit", "/var/lib/containers/storage/overlay",
        ],
        [
            "/home/*/.local/share/futo-backups/devices", "/home/*/.config/futo-backups/device-keys",
        ],
    ];

    public static Schedule SpreadSchedule(Random random)
    {
        var slot = random.Next(48);
        return Schedule.Daily(1 + slot / 12, slot % 12 * 5);
    }
}
