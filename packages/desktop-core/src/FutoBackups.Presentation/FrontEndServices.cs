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

public interface IDialogs
{
    Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel);

    Task ShowWarningsAsync(BackupWarnings warnings);

    Task ShowCloudOnlyAsync(CloudOnlySkip skip);

    Task ShowExclusionsAsync();

    Task ShowChangeRecoveryKeyAsync();

    Task ShowLicencesAsync();

    Task ShowUnlinkAsync();

    Task ShowDeleteBackupAsync();

    Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot);
}

public interface IPickers
{
    Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null);

    Task<string?> PickFileAsync();

    Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension);
}

public interface IClipboard
{
    bool Copy(string text);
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
