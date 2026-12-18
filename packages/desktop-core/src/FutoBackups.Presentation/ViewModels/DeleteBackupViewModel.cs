using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class DeleteBackupViewModel(AppModel model, IBrowser browser, BackupDestination destination = BackupDestination.Futo) : ModelViewModel(model)
{
    private BackupDeletionState State => Model.BackupDeletion;

    private bool IsS3 => destination == BackupDestination.S3;

    private BackupDestination? KeptDestination => Model.Destinations.Where(other => other != destination).Cast<BackupDestination?>().FirstOrDefault();

    public bool IsFinished => (Model.IsResetting && State is BackupDeletionState.Idle) || State is BackupDeletionState.Deleted;

    public string? Title => State switch
    {
        BackupDeletionState.Idle => Text.SettingsDeleteBackupDialogTitle,
        BackupDeletionState.ConfirmingInBrowser => Text.SettingsDeleteBackupConfirmTitle,
        BackupDeletionState.PcStillLinked => Text.SettingsDeleteBackupDeletedTitle,
        BackupDeletionState.Failed => Text.SettingsDeleteBackupFailedTitle,
        _ => null,
    };

    public bool IsIntroducing => State is BackupDeletionState.Idle;

    private bool RetainsOtherBackup => Model.Config.RetainsBackupBesides(destination);

    public string Explanation => (IsS3, KeptDestination, RetainsOtherBackup) switch
    {
        (true, not null, _) => string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteBackupExplainStorageKeeps, Model.Config.Host, Model.Config.For(BackupDestination.S3).DestinationDisplayName),
        (true, null, true) => string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteBackupExplainStorageRetains, Model.Config.Host, Model.Config.For(BackupDestination.S3).DestinationDisplayName),
        (true, null, false) => string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteBackupExplainStorage, Model.Config.Host, Model.Config.For(BackupDestination.S3).DestinationDisplayName),
        (false, not null, _) => string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteBackupExplainKeeps, Model.Config.Host),
        (false, null, true) => string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteBackupExplainRetains, Model.Config.Host),
        _ => string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteBackupExplain, Model.Config.Host),
    };

    public bool ShowsBrowserNote => !IsS3;

    public string UnderstoodText => IsS3 ? Text.SettingsDeleteBackupUnderstoodStorage : Text.SettingsDeleteBackupUnderstood;

    [ObservableProperty]
    public partial bool Understood { get; set; }

    public string? ProgressText => State switch
    {
        BackupDeletionState.Starting => Text.SettingsDeleteBackupOpeningBrowser,
        BackupDeletionState.RemovingThisPc => Text.SettingsDeleteBackupRemovingPc,
        BackupDeletionState.DeletingFromStorage => Text.SettingsDeleteBackupDeleting,
        _ => null,
    };

    public bool ShowsProgress => ProgressText is not null;

    public bool IsConfirmingInBrowser => State is BackupDeletionState.ConfirmingInBrowser;

    public string? Message => State switch
    {
        BackupDeletionState.PcStillLinked when LinuxSessionExpired => RetainsOtherBackup ? Text.SettingsDeleteBackupSignInOrFinish : Text.SettingsDeleteBackupSignInOrClear,
        BackupDeletionState.PcStillLinked { OtherRepositories.Count: 0 } => RetainsOtherBackup ? Text.SettingsDeleteBackupStillLinkedRetains : Text.SettingsDeleteBackupStillLinked,
        BackupDeletionState.PcStillLinked => Text.SettingsDeleteBackupOtherBackups,
        BackupDeletionState.Failed failed => failed.Message,
        _ => null,
    };

    public bool HasMessage => Message is not null;

    public IReadOnlyList<string> OtherBackups => State is BackupDeletionState.PcStillLinked linked ? linked.OtherRepositories.Select(repository => repository.Name).ToList() : [];

    public bool HasOtherBackups => OtherBackups.Count > 0;

    public string OtherBackupsAdvice => RetainsOtherBackup ? Text.SettingsDeleteBackupDeleteThemRetains : Text.SettingsDeleteBackupDeleteThem;

    public string? Detail => State is BackupDeletionState.PcStillLinked { Detail: { } detail } ? detail : null;

    public bool HasDetail => Detail is not null;

    public string PrimaryText => State switch
    {
        BackupDeletionState.Idle => Text.SettingsDeleteBackupButtonShort,
        BackupDeletionState.PcStillLinked => RetainsOtherBackup ? Text.SettingsDeleteBackupFinishWithoutRemoving : Text.SettingsDeleteBackupClearAnyway,
        _ => string.Empty,
    };

    public bool CanUsePrimary => State switch
    {
        BackupDeletionState.Idle => Understood,
        BackupDeletionState.PcStillLinked => !Model.IsResetting,
        _ => true,
    };

    public string SecondaryText => State switch
    {
        BackupDeletionState.ConfirmingInBrowser => Text.SettingsDeleteBackupOpenAgain,
        BackupDeletionState.PcStillLinked { OtherRepositories.Count: 0 } or BackupDeletionState.Failed when !LinuxSessionExpired => Text.CommonTryAgain,
        _ => string.Empty,
    };

    private bool LinuxSessionExpired => Model.SessionExpired && Model.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType;

    public string CloseText => State switch
    {
        BackupDeletionState.RemovingThisPc or BackupDeletionState.DeletingFromStorage => string.Empty,
        BackupDeletionState.PcStillLinked or BackupDeletionState.Failed => Text.CommonClose,
        _ => Text.CommonCancel,
    };

    partial void OnUnderstoodChanged(bool value) => NotifyChanges();

    [RelayCommand]
    private async Task PrimaryAsync()
    {
        switch (State)
        {
            case BackupDeletionState.Idle:
                Model.StartBackupDeletion(destination);
                break;
            case BackupDeletionState.PcStillLinked:
                await Model.ClearDeletedBackupAsync();
                break;
        }
    }

    [RelayCommand]
    private void Secondary()
    {
        switch (State)
        {
            case BackupDeletionState.ConfirmingInBrowser confirming:
                browser.Open(confirming.Url);
                break;
            case BackupDeletionState.PcStillLinked or BackupDeletionState.Failed:
                if (Model.Desktop.ConnectionType != DesktopPlatform.Linux.ConnectionType)
                {
                    Model.DismissBackupDeletion();
                }

                Model.StartBackupDeletion(destination);
                break;
        }
    }

    public void Close()
    {
        Model.CancelBackupDeletion();
        Model.DismissBackupDeletion();
    }
}
