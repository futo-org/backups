using System.ComponentModel;

using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Presentation;

public enum DialogButton
{
    None,
    Primary,
}

public enum ConfirmKind
{
    Normal,
    Destructive,
}

public interface IDialogs
{
    Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal);

    Task ShowWarningsAsync(BackupWarnings warnings);

    Task ShowCloudOnlyAsync(CloudOnlySkip skip);

    Task ShowExclusionsAsync();

    Task ShowChangeRecoveryKeyAsync();

    Task ShowLicencesAsync();

    Task ShowUnlinkAsync();

    Task ShowDeleteBackupAsync();

    Task ShowDeleteBackupAsync(BackupDestination destination) => ShowDeleteBackupAsync();

    Task ShowS3StorageAsync() => Task.CompletedTask;

    Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot, BackupDestination source);
}

public interface IPickers
{
    Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null);

    Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null);

    Task<string?> PickFileAsync();

    Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension);
}

public interface IClipboard
{
    bool Copy(string text);

    bool CopySecret(string text);
}

public interface IKeyPrinter
{
    Task<bool> PrintAsync(string title, IReadOnlyList<string> lines, string footer);
}

public interface IKeyFiles
{
    Task WriteSecretAsync(string path, string text);
}

public interface IBrowser
{
    void Open(Uri url);
}

public interface IFileReveal
{
    Task OpenFolderAsync(string folder);

    Task RevealAsync(string path);
}

public interface IUpdater : INotifyPropertyChanged
{
    bool IsAvailable { get; }

    bool IsChecking { get; }

    string? ReadyVersion { get; }

    bool AutomaticChecksByDefault { get; }

    Task CheckNowAsync();
}

public interface IAppShell
{
    void ShowFolders();

    void Quit();
}

public static class Links
{
    public static readonly Uri Help = new("https://docs.futo.cloud");

    public static readonly Uri Support = new("https://docs.futo.cloud/help/support");

    public static readonly Uri Issues = new("https://github.com/futo-org/backups/issues");
}
