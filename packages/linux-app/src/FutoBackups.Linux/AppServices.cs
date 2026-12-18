using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux;

public sealed class AppServices
{
    private AppServices(AppModel model, LinuxPlatform platform, Adw.Application application, WindowHost host, LinuxKnownFolders knownFolders, SecretStorage secretStorage, Action<string> revealPage, Action quit, Func<Task> startAgain, Uri? updateFeed, DiskSnapshotSources disks, DesktopAutostart autostart)
    {
        Model = model;
        Platform = platform;
        Application = application;
        Host = host;
        KnownFolders = knownFolders;
        SecretStorage = secretStorage;
        Autostart = autostart;
        Dialogs = new LinuxDialogs(host);
        Pickers = new GtkPickers(host, knownFolders);
        Clipboard = new GdkClipboard();
        ReportClipboard = Clipboard;
        Browser = new GtkBrowser(application, host);
        FileReveal = new GtkFileReveal(host);
        Updater = new LinuxUpdater(model, updateFeed is null ? null : UpdateFeed.Reader(new HttpClient { Timeout = TimeSpan.FromSeconds(30) }, updateFeed), Dialogs.AlertAsync, Browser.OpenSoftware, () => host.Visible is not null);
        AppShell = new LinuxAppShell(revealPage, quit);
        KeyFiles = new LinuxKeyFiles();
        KeyPrinter = new CairoKeyPrinter(host);
        Dialogs.ShowWarnings = warnings => WarningsDialog.ShowAsync(this, warnings);
        Status = new StatusViewModel(model, Dialogs, AppShell);
        Shell = new ShellViewModel(model);
        RetryStart = new AsyncRelayCommand(startAgain);
        Mounts = disks.Mounts;
        Snapshots = new DiskSnapshotStatus(model, disks.Snapshots, disks.Mounts);
    }

    public AppModel Model { get; }

    public LinuxPlatform Platform { get; }

    public Adw.Application Application { get; }

    public WindowHost Host { get; }

    public LinuxDialogs Dialogs { get; }

    public GtkPickers Pickers { get; }

    public GdkClipboard Clipboard { get; }

    internal IClipboard ReportClipboard { get; set; }

    public GtkBrowser Browser { get; }

    public GtkFileReveal FileReveal { get; }

    public LinuxUpdater Updater { get; }

    public LinuxAppShell AppShell { get; }

    public LinuxKnownFolders KnownFolders { get; }

    public LinuxKeyFiles KeyFiles { get; }

    public CairoKeyPrinter KeyPrinter { get; }

    public StatusViewModel Status { get; }

    public ShellViewModel Shell { get; }

    public IAsyncRelayCommand RetryStart { get; }

    public ISkippedMounts Mounts { get; }

    public DiskSnapshotStatus Snapshots { get; }

    public SecretStorage SecretStorage
    {
        get;
        set
        {
            if (field == value) return;
            field = value;
            SecretStorageChanged?.Invoke();
        }
    }

    public event Action? SecretStorageChanged;

    public DesktopAutostart Autostart { get; }

    public TrayController? Tray { get; set; }

    public event Action? HelperVersionChanged;

    public string? HelperVersion
    {
        get;
        set
        {
            if (field == value) return;
            field = value;
            HelperVersionChanged?.Invoke();
        }
    }

    public Task<bool> ConfirmSnapshotFoldersAsync(IReadOnlyList<string> folders) =>
        ConfirmSnapshotFoldersAsync(folders, Snapshots, Host, Dialogs);

    internal static async Task<bool> ConfirmSnapshotFoldersAsync(IReadOnlyList<string> folders, DiskSnapshotStatus snapshots, WindowHost host, LinuxDialogs dialogs)
    {
        if (!await snapshots.CheckOnboardingNoticeAsync(folders)) return true;
        if (host.Visible is null) return false;

        var answer = await dialogs.AlertAsync(
            Text.DiskSnapshotsUnavailable, Text.DiskSnapshotsNoticeBody,
            [new(Alerts.Confirm, Text.DiskSnapshotsNoticeAcknowledge, Adw.ResponseAppearance.Suggested)],
            Alerts.Confirm, Alerts.Cancel);
        if (answer != Alerts.Confirm) return false;
        snapshots.AcknowledgeNotice();
        return true;
    }

    public static AppServices Create(AppModel model, LinuxPlatform platform, Adw.Application application, WindowHost host, LinuxKnownFolders knownFolders, SecretStorage secretStorage, Action<string> revealPage, Action quit, Func<Task> startAgain, Uri? updateFeed, DiskSnapshotSources disks, DesktopAutostart autostart) =>
        new(model, platform, application, host, knownFolders, secretStorage, revealPage, quit, startAgain, updateFeed, disks, autostart);
}

public sealed record DiskSnapshotSources(IDiskSnapshotBackups Snapshots, ISkippedMounts Mounts);
