using System.Globalization;
using System.Runtime.InteropServices;

using FutoBackups.Core.Support;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Mounts;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform;

public sealed class LinuxDiagnosticReport(SnapshotHelper? helper, Func<IReadOnlyList<string>> appLog) : IDiagnosticReport
{
    private static readonly TimeSpan ReadLimit = TimeSpan.FromSeconds(3);

    private readonly Lock folderReads = new();
    private readonly Dictionary<string, Task<MountDetails?>> pendingMounts = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Task<FolderProbe>> pendingProbes = new(StringComparer.Ordinal);

    internal Func<string, SafeFileHandle> OpenDirectory { get; init; } = Descriptors.OpenDirectory;

    internal Func<byte[]> ReadMountInfo { get; init; } = () => File.ReadAllBytes("/proc/self/mountinfo");

    public async Task<IReadOnlyList<string>> CollectAsync(DiagnosticContext context, CancellationToken cancellation)
    {
        ArgumentNullException.ThrowIfNull(context);
        var system = ReadLocalAsync("System", _ => SystemFacts(), cancellation);
        var mounts = MountFactsAsync(context, cancellation);
        var helperFacts = HelperFactsAsync(context, cancellation);
        var appLines = appLog();
        var (information, probes, helperLines) = await helperFacts.ConfigureAwait(false);
        return
        [
            "FUTO Backups diagnostic report",
            $"App version: {DiagnosticText.SafeLine(context.AppVersion)}",
            .. await system.ConfigureAwait(false),
            "[Snapshot helper]",
            .. information,
            "[Backed-up folders and mounts]",
            .. await mounts.ConfigureAwait(false),
            "[Snapshot probes]",
            .. probes,
            "[Last run and snapshot notice]",
            .. RunFacts(context),
            "[App log]",
            .. appLines.TakeLast(200).DefaultIfEmpty("No recent app log entries.").Select(DiagnosticText.SafeLine),
            "[Helper log]",
            .. helperLines,
        ];
    }

    private static string[] RunFacts(DiagnosticContext context)
    {
        var lines = new List<string>();
        if (context.LastRun is { } run)
        {
            lines.Add($"Last run status: {run.Status}");
            lines.Add(FormattableString.Invariant($"Last run started: {run.StartedAt:O}"));
            lines.Add(FormattableString.Invariant($"Last run finished: {run.FinishedAt:O}"));
            lines.Add($"Files processed: {run.FilesProcessed?.ToString(CultureInfo.InvariantCulture) ?? "unknown"}");
            lines.Add($"Bytes processed: {run.BytesProcessed?.ToString(CultureInfo.InvariantCulture) ?? "unknown"}");
            lines.Add(FormattableString.Invariant($"Warnings: {run.Warnings?.Total ?? 0}"));
            if (run.Message is { Length: > 0 } message) lines.Add($"Last run message: {DiagnosticText.SafeLine(message)}");
        }
        else
        {
            lines.Add("Last run: none");
        }

        lines.Add($"Last error: {DiagnosticText.SafeLine(context.LastError ?? "none")}");
        lines.Add($"Disk snapshots enabled: {context.UsesDiskSnapshots}");
        lines.Add($"Snapshot notice: {context.SnapshotNoticeAcknowledgedAt?.ToString("O", CultureInfo.InvariantCulture) ?? "not acknowledged"}");
        return [.. lines];
    }

    private async Task<(string[] Information, string[] Probes, string[] Log)> HelperFactsAsync(DiagnosticContext context, CancellationToken cancellation)
    {
        if (helper is null)
        {
            return (["Helper presence: unavailable", "Polkit availability: unavailable"], ["Probe: unavailable"], ["RecentLog: unavailable"]);
        }

        var presence = ReadAsync("Helper presence", helper.IsPresentAsync, present => [present ? "installed or running" : "missing"], cancellation);
        var polkit = ReadAsync("Polkit availability", helper.HasPolkitAsync, available => [available ? "available" : "unavailable"], cancellation);
        var protocol = ReadAsync("Helper protocol", helper.ProtocolAsync, value => [value?.ToString(CultureInfo.InvariantCulture) ?? "unknown"], cancellation);
        var version = ReadAsync("Helper version", helper.ReadVersionAsync, value => [DiagnosticText.SafeLine(value ?? "unknown")], cancellation);
        var recent = ReadAsync("RecentLog", helper.RecentLogAsync,
            lines => lines.Length == 0 ? ["No recent helper log entries."] : lines.Select(line => DiagnosticText.HelperLine(line, context.PathRedactor)).ToArray(),
            cancellation, labelValues: false);
        var probes = ReadAsync("Probe", _ => ProbeFolders(context.Folders, helper),
            rows => ProbeFacts(rows, context.PathRedactor), cancellation, labelValues: false);
        return ([.. await presence.ConfigureAwait(false), .. await version.ConfigureAwait(false),
            .. await protocol.ConfigureAwait(false), .. await polkit.ConfigureAwait(false)],
            await probes.ConfigureAwait(false), await recent.ConfigureAwait(false));
    }

    private static Task<string[]> ReadLocalAsync(string label, Func<CancellationToken, string[]> read, CancellationToken cancellation) =>
        ReadAsync(label, token => Task.Run(() => read(token), token), lines => lines, cancellation, labelValues: false);

    private static async Task<string[]> ReadAsync<T>(string label, Func<CancellationToken, Task<T>> read, Func<T, string[]> format, CancellationToken cancellation, bool labelValues = true)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        limit.CancelAfter(ReadLimit);
        try
        {
            var reading = read(limit.Token);
            _ = reading.ContinueWith(static failed => failed.Exception, CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            var lines = format(await reading.WaitAsync(limit.Token).ConfigureAwait(false));
            return labelValues ? lines.Select(line => $"{label}: {line}").ToArray() : lines;
        }
        catch (Exception error) when (error is OperationCanceledException or TimeoutException || error.InnerException is TimeoutException)
        {
            return [$"{label}: timed out"];
        }
        catch (SnapshotHelperRefusedException error)
        {
            return [$"{label}: {error.ErrorName switch { SnapshotHelper.AccessDeniedError => "access denied", SnapshotHelper.BusyError => "helper busy", _ => "refused" }}"];
        }
        catch (Exception error) when (error is SnapshotHelperUnavailableException or DBusExceptionBase or IOException or UnauthorizedAccessException)
        {
            return [$"{label}: unavailable"];
        }
    }

    private static string[] SystemFacts()
    {
        var os = OsRelease.Parse(OsRelease.Locations.Select(ReadSetting).FirstOrDefault(value => value.Length > 0) ?? string.Empty);
        var appPath = Environment.ProcessPath ?? string.Empty;
        var installType = File.Exists("/.flatpak-info") ? "Flatpak"
            : Environment.GetEnvironmentVariable("SNAP") is not null ? "Snap"
            : Environment.GetEnvironmentVariable("APPIMAGE") is not null ? "AppImage"
            : IsSystemPackage(appPath) ? SystemPackage()
            : "standalone or development build";
        return
        [
            "[System]",
            $"Install type: {installType}",
            $"OS release: {DiagnosticText.SafeLine(os.PrettyName)}",
            $"OS version: {DiagnosticText.SafeLine(os.VersionId)}",
            $"Kernel: {DiagnosticText.SafeLine(ReadSetting("/proc/sys/kernel/osrelease") is { Length: > 0 } release ? release : Environment.OSVersion.Version.ToString())}",
            $"Architecture: {RuntimeInformation.OSArchitecture}",
            $"Desktop: {DesktopName()}",
            $"Session type: {Environment.GetEnvironmentVariable("XDG_SESSION_TYPE")?.ToLowerInvariant() switch { "wayland" => "Wayland", "x11" => "X11", "tty" => "TTY", _ => "unknown" }}",
            $"SELinux: {ReadSetting("/sys/fs/selinux/enforce") switch { "1" => "enforcing", "0" => "permissive", _ => "unavailable" }}",
            $"AppArmor: {ReadSetting("/sys/module/apparmor/parameters/enabled") switch { "Y" => AppArmorMode(), "N" => "disabled", _ => "unavailable" }}",
        ];
    }

    internal static bool IsSystemPackage(string appPath) =>
        appPath.StartsWith("/usr/lib/futo-backups/", StringComparison.Ordinal) ||
        appPath.StartsWith("/usr/libexec/futo-backups/", StringComparison.Ordinal);

    private static string SystemPackage() =>
        File.Exists("/var/lib/dpkg/status") ? "DEB package"
        : Directory.Exists("/usr/lib/sysimage/rpm") || Directory.Exists("/var/lib/rpm") ? "RPM package"
        : Directory.Exists("/var/lib/pacman/local") ? "Arch package"
        : "system package";

    private static string DesktopName() => Environment.GetEnvironmentVariable("XDG_CURRENT_DESKTOP")?.ToLowerInvariant().Split(':') switch
    {
        { } names when names.Contains("gnome") => "GNOME",
        { } names when names.Contains("kde") => "KDE",
        { } names when names.Contains("xfce") => "Xfce",
        { } names when names.Contains("cinnamon") || names.Contains("x-cinnamon") => "Cinnamon",
        { } names when names.Contains("mate") => "MATE",
        { } names when names.Contains("lxqt") => "LXQt",
        { } names when names.Contains("cosmic") => "COSMIC",
        { } names when names.Contains("hyprland") => "Hyprland",
        { } names when names.Contains("sway") => "Sway",
        _ => "unknown",
    };

    private static string AppArmorMode()
    {
        var profile = ReadSetting("/proc/self/attr/apparmor/current");
        return profile switch
        {
            "unconfined" => "enabled, app unconfined",
            _ when profile.EndsWith("(enforce)", StringComparison.Ordinal) => "app profile enforcing",
            _ when profile.EndsWith("(complain)", StringComparison.Ordinal) => "app profile in complain mode",
            _ => "enabled",
        };
    }

    private static string ReadSetting(string path)
    {
        try
        {
            return File.ReadAllText(path).Trim();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return string.Empty;
        }
    }

    private async Task<string[]> MountFactsAsync(DiagnosticContext context, CancellationToken cancellation)
    {
        if (context.Folders.Count == 0) return ["No folders configured."];
        var mounts = new Lazy<MountDetails[]>(ReadVisibleMounts);
        Task<MountDetails?>[] reads;
        lock (folderReads)
        {
            RemoveCompleted(pendingMounts);
            reads = context.Folders.Select(folder =>
            {
                if (!pendingMounts.TryGetValue(folder, out var read))
                {
                    read = Task.Run(() => FindMount(folder, mounts));
                    pendingMounts.Add(folder, read);
                }

                return read;
            }).ToArray();
        }

        var reports = context.Folders.Select(async (folder, index) =>
        {
            var label = FormattableString.Invariant($"Folder {index + 1}");
            var lines = await ReadAsync($"{label} mount", _ => reads[index], mount => MountFacts(label, mount, context.PathRedactor),
                cancellation, labelValues: false).ConfigureAwait(false);
            return new[] { $"{label}: {SensitiveValue(folder, context.PathRedactor)}" }.Concat(lines);
        });
        return (await Task.WhenAll(reports).ConfigureAwait(false)).SelectMany(lines => lines).ToArray();
    }

    private MountDetails? FindMount(string folder, Lazy<MountDetails[]> mounts)
    {
        using var handle = OpenDirectory(folder);
        var real = Descriptors.PathOf(handle) ?? folder;
        return mounts.Value.FirstOrDefault(mount => MountTable.IsSameOrUnder(mount.Entry.MountPoint, real));
    }

    private MountDetails[] ReadVisibleMounts()
    {
        var details = MountTable.ParseDetails(ReadMountInfo());
        var visible = MountTable.Visible(details.Select(mount => mount.Entry).ToArray()).Select(entry => entry.Id).ToHashSet();
        return details.Where(mount => visible.Contains(mount.Entry.Id)).OrderByDescending(mount => mount.Entry.MountPoint.Length).ToArray();
    }

    private static string[] MountFacts(string label, MountDetails? mount, PathRedactor? redactor) => mount is null
        ? [$"{label} mount: unavailable"]
        :
        [
            $"{label} filesystem: {DiagnosticText.SafeLine(mount.Entry.Filesystem)}",
            $"{label} mount source: {SensitiveValue(mount.Source, redactor)}",
            $"{label} mount options: {MountOptions(mount)}",
        ];

    private Task<FolderProbe[]> ProbeFolders(IReadOnlyList<string> folders, SnapshotHelper snapshotHelper)
    {
        lock (folderReads)
        {
            RemoveCompleted(pendingProbes);
            var missing = folders.Distinct(StringComparer.Ordinal).Where(folder => !pendingProbes.ContainsKey(folder)).ToArray();
            if (missing.Length > 0)
            {
                var probing = Task.Run(async () =>
                {
                    using var limit = new CancellationTokenSource(ReadLimit);
                    return await snapshotHelper.ProbeDiagnosticsAsync(missing, limit.Token).ConfigureAwait(false);
                });
                for (var index = 0; index < missing.Length; index++)
                {
                    pendingProbes.Add(missing[index], ProbeRowAsync(probing, index));
                }
            }

            return Task.WhenAll(folders.Select(folder => pendingProbes[folder]));
        }
    }

    private static async Task<FolderProbe> ProbeRowAsync(Task<IReadOnlyList<FolderProbe>> probing, int index) =>
        (await probing.ConfigureAwait(false))[index];

    private static void RemoveCompleted<T>(Dictionary<string, Task<T>> reads)
    {
        foreach (var folder in reads.Where(entry => entry.Value.IsCompleted).Select(entry => entry.Key).ToArray())
        {
            reads.Remove(folder);
        }
    }

    private static string SensitiveValue(string value, PathRedactor? redactor) =>
        redactor?.OpaquePlaceholder(value) ?? DiagnosticText.SafeLine(value);

    internal static string MountOptions(MountDetails mount)
    {
        var allowed = mount.MountOptions.Split(',').Concat(mount.SuperOptions.Split(',')).Distinct(StringComparer.Ordinal).Where(option =>
            option is "ro" or "rw" or "nosuid" or "nodev" or "noexec" or "noatime" or "nodiratime" or "relatime" or "strictatime" or "lazytime"
                or "sync" or "async" or "dirsync" or "discard" or "discard=async" or "ssd" or "ssd_spread" or "degraded" or "autodefrag" or "seclabel"
                or "sec=sys" or "sec=krb5" or "sec=krb5i" or "sec=krb5p" or "user_xattr" or "acl" or "noacl" or "noquota"
                or "data=ordered" or "data=writeback" or "data=journal" or "errors=remount-ro" or "errors=continue" or "errors=panic"
                or "nouuid" or "norecovery" or "noload" or "soft" or "hard" or "nolock" or "local_lock=none" or "proto=tcp" or "proto=udp"
            || (option.Split('=', 2) is [var key, var value] && key is "vers" or "minorversion" or "subvolid" or "rsize" or "wsize" or "timeo" or "retrans"
                && value.Length > 0 && value.All(ch => char.IsAsciiDigit(ch) || ch == '.')));
        return string.Join(',', allowed.DefaultIfEmpty("none reported"));
    }

    private static string[] ProbeFacts(IReadOnlyList<FolderProbe> probes, PathRedactor? redactor)
    {
        var lines = new List<string>();
        for (var index = 0; index < probes.Count; index++)
        {
            var probe = probes[index];
            var label = FormattableString.Invariant($"Folder {index + 1} probe");
            AddProbe(lines, label, probe.Filesystem, probe.Method, probe.Snapshot ? "snapshot" : "live", probe.Reason, probe.Detail, redactor);
            for (var nestedIndex = 0; nestedIndex < probe.Nested.Count; nestedIndex++)
            {
                var nested = probe.Nested[nestedIndex];
                var unit = FormattableString.Invariant($"Folder {index + 1} nested unit {nestedIndex + 1}");
                lines.Add($"{unit}: {SensitiveValue(nested.Path, redactor)}");
                AddProbe(lines, unit, nested.Filesystem, nested.Method, nested.Source, nested.Reason, nested.Detail, redactor);
            }
        }

        return lines.Count == 0 ? ["No folders to probe."] : [.. lines];
    }

    private static void AddProbe(List<string> lines, string label, string filesystem, string method, string source, string reason, string detail, PathRedactor? redactor)
    {
        lines.Add($"{label} filesystem: {DiagnosticText.SafeLine(filesystem)}");
        lines.Add($"{label} method: {DiagnosticText.SafeLine(method)}");
        lines.Add($"{label} source: {DiagnosticText.SafeLine(source)}");
        if (reason.Length > 0) lines.Add($"{label} reason: {DiagnosticText.SafeLine(reason)}");
        if (detail.Length > 0) lines.Add($"{label} detail: {SensitiveValue(detail, redactor)}");
    }
}
