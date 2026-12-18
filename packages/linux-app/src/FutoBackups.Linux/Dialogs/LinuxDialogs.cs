using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Dialogs;

public sealed class LinuxDialogs(WindowHost host, AlertPresenter? presentAlert = null) : IDialogs
{
    private readonly HashSet<string> openAlerts = [];
    private readonly AlertPresenter presentAlert = presentAlert ?? ((heading, body, responses, defaultResponse, closeResponse) => Alerts.Show(host, heading, body, responses, defaultResponse, closeResponse));

    public bool IsOpen { get; private set; }

    public bool IsAlertOpen => openAlerts.Count > 0;

    public bool IsBusy => IsOpen || IsAlertOpen;

    public Action? ShowAbout { get; set; }

    public Func<BackupWarnings, Task>? ShowWarnings { get; set; }

    public Func<Task>? ShowExclusions { get; set; }

    public Func<Snapshot, BackupDestination, Task<IReadOnlyList<SnapshotEntry>?>>? Browse { get; set; }

    public Func<Task>? ShowChangeRecoveryKey { get; set; }

    public Func<Task>? ShowUnlink { get; set; }

    public Func<BackupDestination, Task>? ShowDeleteBackup { get; set; }

    public Func<Task>? ShowS3Storage { get; set; }

    public event Action? Closed;

    public bool Present(Adw.Dialog dialog, Action? closed = null)
    {
        if (IsBusy || host.Window is not { } window) return false;
        if (!window.GetVisible())
        {
            host.Show();
        }

        IsOpen = true;
        dialog.OnClosed += (_, _) =>
        {
            IsOpen = false;
            closed?.Invoke();
            Closed?.Invoke();
        };
        dialog.Present(window);
        return true;
    }

    public bool PresentWindow(Gtk.Window dialog)
    {
        if (IsBusy || host.Window is not { } window) return false;
        if (!window.GetVisible())
        {
            host.Show();
        }

        IsOpen = true;
        dialog.SetTransientFor(window);
        dialog.SetModal(true);
        void Unmapped(Gtk.Widget sender, EventArgs args)
        {
            dialog.OnUnmap -= Unmapped;
            IsOpen = false;
            Closed?.Invoke();
        }

        dialog.OnUnmap += Unmapped;
        dialog.Present();
        return true;
    }

    public async Task<string> AlertAsync(string heading, string body, IReadOnlyList<AlertResponse> responses, string defaultResponse, string closeResponse)
    {
        if (!openAlerts.Add(heading)) return closeResponse;
        try
        {
            return await presentAlert(heading, body, responses, defaultResponse, closeResponse);
        }
        finally
        {
            openAlerts.Remove(heading);
        }
    }

    public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal) =>
        Alerts.ConfirmAsync(this, title, body, confirm, cancel, kind);

    public Task ShowWarningsAsync(BackupWarnings warnings) => ShowWarnings?.Invoke(warnings) ?? Task.CompletedTask;

    public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => Task.CompletedTask;

    public Task ShowExclusionsAsync() => ShowExclusions?.Invoke() ?? Task.CompletedTask;

    public Task ShowChangeRecoveryKeyAsync() => ShowChangeRecoveryKey?.Invoke() ?? Task.CompletedTask;

    public Task ShowLicencesAsync()
    {
        ShowAbout?.Invoke();
        return Task.CompletedTask;
    }

    public Task ShowUnlinkAsync() => ShowUnlink?.Invoke() ?? Task.CompletedTask;

    public Task ShowDeleteBackupAsync() => ShowDeleteBackupAsync(BackupDestination.Futo);

    public Task ShowDeleteBackupAsync(BackupDestination destination) => ShowDeleteBackup?.Invoke(destination) ?? Task.CompletedTask;

    public Task ShowS3StorageAsync() => ShowS3Storage?.Invoke() ?? Task.CompletedTask;

    public Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot, BackupDestination source) => Browse?.Invoke(snapshot, source) ?? Task.FromResult<IReadOnlyList<SnapshotEntry>?>(null);
}
