using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class StatusViewModel(AppModel model, IDialogs dialogs, IAppShell shell) : ModelViewModel(model)
{
    private StatusSummary Summary => Model.Status;

    public bool HasError => Model.LastError is not null && Model.Activity is null;

    public string ErrorText => Model.LastError ?? string.Empty;

    [RelayCommand]
    private void DismissError()
    {
        Model.LastError = null;
        Model.ConfigLoadFailure = null;
    }

    public bool HasRefusal => Model.BusyRefusal is not null;

    public string RefusalText => Model.BusyRefusal ?? string.Empty;

    [RelayCommand]
    private void DismissRefusal() => Model.DismissBusyRefusal();

    [RelayCommand]
    private void BackUpNow() => Model.BackUpNow();

    [RelayCommand]
    private Task SignInAsync() => Model.StartLoginAsync();

    [RelayCommand]
    private void EnterRecoveryKey() => Model.ShowRecoveryKeyStep(new RecoveryKeyStep.ImportKey());

    [RelayCommand]
    private void AddFolders() => shell.ShowFolders();

    [RelayCommand]
    private async Task CancelAsync()
    {
        if (!Model.CanCancelActivity) return;
        var restoring = Model.Activity == ActivityPhase.Restoring;
        var confirmed = await dialogs.ConfirmAsync(
            restoring ? Text.OverviewCancelRestoreTitle : Text.OverviewCancelBackupTitle,
            restoring ? Text.OverviewCancelRestoreBody : Text.OverviewCancelBackupBody,
            CancelActionLabel,
            Text.OverviewKeepGoing,
            ConfirmKind.Destructive);
        if (confirmed)
        {
            Model.Cancel();
        }
    }

    [RelayCommand]
    private async Task SignOutAsync()
    {
        var confirmed = await dialogs.ConfirmAsync(Text.OverviewSignOutTitle, Text.OverviewSignOutBody, Text.CommonSignOut, Text.CommonCancel, ConfirmKind.Destructive);
        if (confirmed)
        {
            Model.Logout();
        }
    }

    public string StatusTitle => Summary.Title;

    public string StatusSubtitle
    {
        get
        {
            if (!SignedIn || Model.Config.RepositoryId is null || (Model.Activity is null && Model.Retry is null && Model.Config.LastRun is { Status: BackupStatus.Complete, Message: null or "" })) return Summary.Subtitle;
            var history = Model.Config.LastComplete is { } time
                ? string.Format(System.Globalization.CultureInfo.CurrentCulture, Text.StatusLastComplete, Format.Relative(time))
                : Text.StatusNoComplete;
            return string.IsNullOrEmpty(Summary.Subtitle) ? history : $"{Summary.Subtitle} · {history}";
        }
    }

    public string CompactTitle => ShowsSummaryWhenCompact ? Summary.Title : Text.CommonNotSignedIn;

    public string CompactSubtitle => ShowsSummaryWhenCompact ? Summary.Subtitle : Text.TraySignInHint;

    private bool ShowsSummaryWhenCompact => Model.SignedIn || Model.SessionLoadFailure is not null;

    public StatusIcon Icon => Summary.Icon;

    public StatusTint Tint => Summary.Tint;

    public bool NeedsAttention => Summary.NeedsAttention;

    public bool IsBusy => Model.Activity is not null;

    public bool IsRestoring => Model.Activity == ActivityPhase.Restoring;

    public bool HasProgress => Summary.Progress is not null && !Summary.Busy;

    public bool ShowsBusyRing => IsBusy && !HasProgress;

    public bool ShowsStatusRing => !IsBusy;

    public double ProgressPercent => (Summary.Progress ?? 0) * 100;

    public string ProgressText => $"{(int)ProgressPercent}%";

    public string? SidebarProgress => HasProgress ? ProgressText : null;

    public bool HasSidebarProgress => SidebarProgress is not null;

    public bool ShowsBackUpAction => Summary.Action is StatusAction.BackUp or StatusAction.TryAgain;

    public string BackUpActionLabel => Summary.Action == StatusAction.TryAgain ? Text.CommonTryAgain : Text.CommonBackUpNow;

    public bool ShowsAddFoldersAction => Summary.Action == StatusAction.AddFolders;

    public bool ShowsCancelAction => Summary.Action == StatusAction.Cancel && Model.CanCancelActivity;

    public string CancelActionLabel => Model.Activity?.CancelLabel() ?? string.Empty;

    public bool ShowsSignInAction => Summary.Action == StatusAction.SignIn;

    public bool ShowsRecoveryKeyAction => Summary.Action == StatusAction.EnterRecoveryKey;

    public bool CanBackUp => Model.CanBackUpNow;

    public bool IsUploading => Model.Activity == ActivityPhase.BackingUp && !Model.IsCancelling;

    public UploadSpeed? Speed => Model.Speed;

    public bool HasUploadStarted => Model.Speed?.HasStarted == true;

    public bool HasNoUploadYet => !HasUploadStarted;

    public string UploadRate => Model.Speed is { } speed ? Format.Rate(speed.BytesPerSecond) : string.Empty;

    public string UploadDetails => Model.Speed is { } speed ? (speed with { Throttle = Model.Config.Throttle }).Details(DateTime.Now) : string.Empty;

    public string UploadSummary => Model.Speed?.AccessibilitySummary ?? Text.StatusPreparingUpload;

    public string NextBackup => Model.NextBackupText;

    public string LastBackupText => Model.Config.LastComplete is { } finished ? Format.Relative(finished) : "—";

    public string? LastBackupTooltip => Summary.Time is { } time ? Format.Absolute(time) : null;

    public bool SignedIn => Model.SignedIn;
}
