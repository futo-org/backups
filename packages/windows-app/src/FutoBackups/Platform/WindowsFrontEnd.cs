using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Pages;
using FutoBackups.Pages.History;
using FutoBackups.Pages.Overview;
using FutoBackups.Pages.Settings;
using FutoBackups.Presentation;
using FutoBackups.ResticWrapper;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups.Platform;

public sealed class WindowsDialogs : IDialogs
{
    public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal) => DialogHost.ConfirmAsync(title, body, confirm, cancel);

    public Task ShowWarningsAsync(BackupWarnings warnings) => DialogHost.ShowAsync(new WarningsDialog(warnings));

    public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => DialogHost.ShowAsync(new CloudOnlyDialog(skip));

    public Task ShowExclusionsAsync() => DialogHost.ShowAsync(new ExclusionListDialog(App.Model));

    public Task ShowChangeRecoveryKeyAsync() => DialogHost.ShowAsync(new ChangeRecoveryKeyDialog());

    public Task ShowLicencesAsync() => DialogHost.ShowAsync(new LicencesDialog());

    public Task ShowUnlinkAsync() => DialogHost.ShowAsync(new UnlinkDialog());

    public Task ShowDeleteBackupAsync() => ShowDeleteBackupAsync(BackupDestination.Futo);

    public Task ShowDeleteBackupAsync(BackupDestination destination) => DialogHost.ShowAsync(new DeleteBackupDialog(destination));

    public Task ShowS3StorageAsync() => DialogHost.ShowAsync(new S3StorageDialog());

    public async Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot, BackupDestination source)
    {
        var browser = new SnapshotBrowser(snapshot, source, App.Model);
        return await DialogHost.ShowAsync(browser) == ContentDialogResult.Primary ? browser.ViewModel.SelectedEntries : null;
    }
}

public sealed class WindowsPickers(IKnownFolders known) : IPickers
{
    public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) =>
        Pickers.PickFolderAsync(App.Window!, commitText, startIn switch
        {
            null => null,
            StandardFolder.Downloads => Pickers.DownloadsFolder,
            { } folder => known.PathOf(folder),
        });

    public async Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) =>
        await PickFolderAsync(commitText, startIn) is { } path ? [path] : [];

    public Task<string?> PickFileAsync() => Pickers.PickFileAsync(App.Window!);

    public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Pickers.PickSaveFileAsync(App.Window!, suggestedName, typeName, extension);
}

public sealed class WindowsFiles : IFileReveal, IClipboard
{
    public Task OpenFolderAsync(string folder) => FileExplorer.OpenAsync(folder);

    public Task RevealAsync(string path) => FileExplorer.RevealAsync(path);

    public bool Copy(string text) => FileExplorer.Copy(text);

    public bool CopySecret(string text) => FileExplorer.Copy(text);
}

public sealed class WindowsBrowser : IBrowser
{
    public void Open(Uri url) => FileExplorer.OpenUrl(url);
}

public sealed class WindowsShell : IAppShell
{
    public void ShowFolders() => App.Window?.ShowPage("folders");

    public void Quit() => App.Quit();
}
