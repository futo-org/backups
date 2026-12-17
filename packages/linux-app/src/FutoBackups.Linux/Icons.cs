using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Status;
using FutoBackups.Linux.Platform;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux;

public static class LinuxIcons
{
    public const string App = "org.futo.Backups";
    public const string Tray = "org.futo.Backups-symbolic";

    public static readonly string[] BundleEssentials = ["folder-documents-symbolic"];
    public static readonly string[] BundleEssentialsAndMedia = ["folder-pictures-symbolic"];
    public static readonly string[] BundleEverything = ["user-home-symbolic"];
    public static readonly string[] Add = ["list-add-symbolic"];
    public static readonly string[] Remove = ["list-remove-symbolic"];
    public static readonly string[] Copy = ["edit-copy-symbolic"];
    public static readonly string[] Save = ["document-save-symbolic"];
    public static readonly string[] Print = ["document-print-symbolic"];
    public static readonly string[] Done = ["object-select-symbolic"];
    public static readonly string[] Error = ["dialog-error-symbolic"];
    public static readonly string[] Warning = ["dialog-warning-symbolic"];
    public static readonly string[] NeedsAttention = ["dialog-warning-symbolic"];
    public static readonly string[] Info = ["dialog-information-symbolic"];
    public static readonly string[] Next = ["go-next-symbolic"];
    public static readonly string[] Back = ["go-previous-symbolic"];
    public static readonly string[] Expanded = ["pan-down-symbolic"];
    public static readonly string[] Collapsed = ["pan-end-symbolic"];
    public static readonly string[] PauseSchedule = ["media-playback-pause-symbolic"];
    public static readonly string[] Resume = ["media-playback-start-symbolic"];
    public static readonly string[] NextBackupTile = ["x-office-calendar-symbolic"];
    public static readonly string[] ProtectedTile = ["drive-harddisk-symbolic"];
    public static readonly string[] SnapshotsTile = ["document-open-recent-symbolic"];
    public static readonly string[] Schedule = ["preferences-system-time-symbolic", "alarm-symbolic"];
    public static readonly string[] FailureNotifications = ["preferences-system-notifications-symbolic", "preferences-desktop-notification-symbolic", "futo-backups-notification-symbolic"];
    public static readonly string[] TelemetryCollects = ["futo-backups-diagnostics-symbolic"];
    public static readonly string[] TelemetryNever = ["view-conceal-symbolic", "view-hidden-symbolic"];
    public static readonly string[] Computer = ["computer-symbolic"];
    public static readonly string[] NetworkFolder = ["folder-remote-symbolic"];
    public static readonly string[] LockCause = ["changes-prevent-symbolic"];
    public static readonly string[] PermissionCause = ["action-unavailable-symbolic"];
    public static readonly string[] ChangedCause = ["view-refresh-symbolic"];
    public static readonly string[] Refresh = ["view-refresh-symbolic"];
    public static readonly string[] Search = ["system-search-symbolic"];
    public static readonly string[] Undo = ["edit-undo-symbolic"];
    public static readonly string[] OpenFolder = ["folder-open-symbolic"];
    public static readonly string[] SidebarOverview = ["futo-backups-overview-symbolic"];
    public static readonly string[] SidebarFolders = ["folder-symbolic"];
    public static readonly string[] SidebarHistory = ["document-open-recent-symbolic"];
    public static readonly string[] SidebarSettings = ["preferences-system-symbolic"];
    public static readonly string[] PrimaryMenu = ["open-menu-symbolic"];
    public static readonly string[] Dismiss = ["window-close-symbolic"];
    public static readonly string[] File = ["text-x-generic-symbolic"];
    public static readonly string[] AddFolders = ["folder-new-symbolic"];
    public static readonly string[] Folder = ["folder-symbolic"];
    public static readonly string[] ReadFromSnapshot = ["object-select-symbolic"];
    public static readonly string[] ReadLive = ["dialog-information-symbolic"];
    public static readonly string[] NotBackedUp = ["dialog-warning-symbolic"];
    public static readonly string[] SnapshotSource = ["drive-harddisk-symbolic"];
    public static readonly string[] SkippedSource = ["folder-remote-symbolic"];
    public static readonly string[] LearnMore = ["help-about-symbolic"];

    private static readonly (UserDirectory Directory, string Icon)[] UserFolderIcons =
    [
        (UserDirectory.Desktop, "user-desktop-symbolic"),
        (UserDirectory.Documents, "folder-documents-symbolic"),
        (UserDirectory.Download, "folder-download-symbolic"),
        (UserDirectory.Music, "folder-music-symbolic"),
        (UserDirectory.Pictures, "folder-pictures-symbolic"),
        (UserDirectory.Videos, "folder-videos-symbolic"),
        (UserDirectory.Templates, "folder-templates-symbolic"),
        (UserDirectory.PublicShare, "folder-publicshare-symbolic"),
    ];

    public static IReadOnlyList<string[]> All =>
    [
        .. Enum.GetValues<StatusIcon>().Select(StatusNames),
        BundleEssentials, BundleEssentialsAndMedia, BundleEverything, Add, Remove, Copy, Save, Print, Done, Error, Warning, NeedsAttention, Info, Next, Back, Expanded, Collapsed,
        PauseSchedule, Resume, NextBackupTile, ProtectedTile, SnapshotsTile, Schedule, FailureNotifications, TelemetryCollects, TelemetryNever, Computer, NetworkFolder,
        LockCause, PermissionCause, ChangedCause, Refresh, Search, Undo, OpenFolder, SidebarOverview, SidebarFolders, SidebarHistory, SidebarSettings, PrimaryMenu, Dismiss, File, AddFolders, Folder,
        ReadFromSnapshot, ReadLive, NotBackedUp, SnapshotSource, SkippedSource, LearnMore,
        .. UserFolderIcons.Select(folder => new[] { folder.Icon }), ["folder-symbolic"], ["drive-harddisk-symbolic"],
    ];

    public static string[] StatusNames(StatusIcon icon) => icon switch
    {
        StatusIcon.Check => ["object-select-symbolic"],
        StatusIcon.Cross => ["window-close-symbolic"],
        StatusIcon.Warning => ["dialog-warning-symbolic"],
        StatusIcon.Upload => ["go-up-symbolic"],
        StatusIcon.Download => ["download-symbolic", "document-save-symbolic"],
        StatusIcon.Search => ["system-search-symbolic"],
        StatusIcon.Pause => ["media-playback-pause-symbolic"],
        StatusIcon.Key => ["dialog-password-symbolic"],
        StatusIcon.Folder => ["folder-new-symbolic"],
        StatusIcon.Delete => ["user-trash-symbolic"],
        _ => ["avatar-default-symbolic"],
    };

    public static string FolderName(string path, string home, UserDirectories directories)
    {
        var folder = Trimmed(path);
        if (folder == "/") return "drive-harddisk-symbolic";
        if (PathStyle.Unix.PathEquals(folder, Trimmed(home))) return "user-home-symbolic";
        foreach (var (directory, icon) in UserFolderIcons)
        {
            if (PathStyle.Unix.PathEquals(folder, Trimmed(directories.PathOf(directory)))) return icon;
        }

        return "folder-symbolic";
    }

    private static string Trimmed(string path) => path.Length > 1 ? path.TrimEnd('/') : path;

    public static Gio.Icon Themed(string[] names) => names.Length == 1 ? Gio.ThemedIcon.NewWithDefaultFallbacks(names[0]) : Gio.ThemedIcon.NewFromNames(names);

    public static Gio.Icon ForStatus(StatusIcon icon) => Themed(StatusNames(icon));

    public static string[] BundleNames(FolderBundle bundle) => bundle switch
    {
        FolderBundle.Essentials => BundleEssentials,
        FolderBundle.EssentialsAndMedia => BundleEssentialsAndMedia,
        _ => BundleEverything,
    };

    public static Gio.Icon ForFolder(string path, string home, UserDirectories directories) => Themed([FolderName(path, home, directories)]);

    public static Gio.Icon ForEntry(ResticNodeKind kind, string name, bool isRoot, string home, UserDirectories directories)
    {
        if (kind == ResticNodeKind.Directory) return isRoot ? ForFolder(name, home, directories) : Themed(["folder-symbolic"]);
        var type = Gio.Functions.ContentTypeGuess(name, null, out _);
        return Gio.Functions.ContentTypeGetSymbolicIcon(type) ?? Themed(File);
    }

    public static Gtk.Image Image(string[] names, int size = 0)
    {
        var image = Gtk.Image.NewFromGicon(Themed(names));
        if (size > 0)
        {
            image.SetPixelSize(size);
        }

        return image;
    }
}
