using System.ComponentModel;
using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class SettingsViewModel : ModelViewModel
{
    private static readonly int[] SupportRunChoices = [0, 1, 3, 5, 10, AppModel.MaxSupportRuns];

    private readonly IUpdater updater;
    private readonly IDialogs dialogs;
    private readonly IBrowser browser;
    private readonly RecoveryKeyReveal recoveryKey = new();
    private bool editingCustomRetention;
    private SnapshotRetention loadedRetention;
    private SnapshotRetention? shownRetentionDuringSave;
    private int? requestedPresetIndex;
    private int retentionSelection;
    private Task presetSave = Task.CompletedTask;
    private Task quietHoursSave = Task.CompletedTask;

    public SettingsViewModel(AppModel model, IUpdater updater, IDialogs dialogs, IBrowser browser)
        : base(model)
    {
        this.updater = updater;
        this.dialogs = dialogs;
        this.browser = browser;
        Watch(updater);
        Name = new TextSetting(() => Model.ThisRepository?.Name ?? Model.Config.Host, Model.RenameRepositoryAsync);
        Limit = new TextSetting(() => LimitText, ApplyLimitAsync);
        loadedRetention = Model.Config.SnapshotRetention;
        Retention = new RetentionEditor(() => Model.Config.SnapshotRetention, RequestCustomRetentionAsync);
        editingCustomRetention = RetentionPresets.Matching(Model.Config.SnapshotRetention) is null;
    }

    public static IReadOnlyList<string> ParallelismLabels => [Text.SettingsAutomatic, .. AppConfig.ParallelismChoices.Select(choice => choice.ToString(CultureInfo.CurrentCulture))];

    public static IReadOnlyList<string> RetentionChoices => [.. RetentionPresets.All.Select(preset => preset.Label()), Text.SettingsRetentionCustom];

    public static IReadOnlyList<string> SupportRunLabels => SupportRunChoices.Select(runs => runs switch
    {
        0 => Text.SettingsSupportRunsOff,
        1 => Text.SettingsSupportOneRun,
        _ => string.Format(CultureInfo.CurrentCulture, Text.SettingsSupportRuns, runs),
    }).ToList();

    public static IReadOnlyList<string> BackupOrderLabels => [.. DestinationOrders.All.Select(order => order.Label())];

    public static IReadOnlyList<string> RunAnywayLabels =>
        [Text.SettingsRunAnywayNever, .. BackupConditions.RunAnywayChoices.Select(days => days == 1 ? Text.SettingsRunAnywayOneDay : string.Format(CultureInfo.CurrentCulture, Text.SettingsRunAnywayDays, days))];

    public TextSetting Name { get; }

    public TextSetting Limit { get; }

    public RetentionEditor Retention { get; }

    public string Email => AccountViewModel.EmailOf(Model);

    public string Initials => AccountViewModel.InitialsOf(Email);

    public string ServerLine => AccountViewModel.ServerLineOf(Model);

    public bool HasSession => Model.HasSession;

    public bool ShowsManageAccount => Model.HasSession;

    public bool CanChangeStorage => Model.CanChangeStorage;

    private bool BacksUpOnlyToS3 => Model.Destinations is [BackupDestination.S3] || (!Model.HasSession && Model.Config.S3 is not null);

    private bool IsSettingUp(BackupDestination destination) => Model.SetupDestination == destination && (Model.IsSettingUpAnother || !Model.SignedIn);

    public bool IsFutoOn => Model.IsOn(BackupDestination.Futo);

    public bool ShowsFutoSignIn => !Model.HasSession && Model.Login is not LoginState.Waiting;

    public bool ShowsFutoSetUp => Model.HasSession && !IsFutoOn && !IsSettingUpFuto;

    public bool IsSettingUpFuto => IsSettingUp(BackupDestination.Futo) && Model.Login is LoginState.Waiting or LoginState.Finishing;

    public string FutoDetail => Model.Login switch
    {
        LoginState.Waiting when Model.SetupDestination == BackupDestination.Futo => Text.FlowApproveInBrowser,
        LoginState.Finishing when IsSettingUp(BackupDestination.Futo) => Text.StorageSettingUp,
        LoginState.Failed failed when IsSettingUp(BackupDestination.Futo) => failed.Message,
        _ when !Model.HasSession => Text.CommonNotSignedIn,
        _ when !IsFutoOn => string.Format(CultureInfo.CurrentCulture, Text.StorageSignedInOff, AccountName),
        _ => string.Format(CultureInfo.CurrentCulture, Text.StorageSignedInOn, AccountName, Model.Config.ServerDisplayName),
    };

    private string AccountName => Model.Account?.Email ?? Text.StorageYourAccount;

    public bool HasS3 => Model.Config.S3 is not null;

    public bool ShowsS3SetUp => !HasS3;

    public bool IsSettingUpS3 => IsSettingUp(BackupDestination.S3) && Model.Login is LoginState.Finishing;

    public string S3Detail => Model.Config.S3 is not { } s3
        ? Text.StorageS3Hint
        : Model.Login switch
        {
            LoginState.Finishing when IsSettingUp(BackupDestination.S3) => Text.StorageSettingUp,
            LoginState.Failed failed when IsSettingUp(BackupDestination.S3) => failed.Message,
            _ => $"{s3.BucketLocation} · {s3.HostDisplayName}",
        };

    public bool IsS3On => Model.IsOn(BackupDestination.S3);

    public string DeleteFutoTitle => Model.HasBothDestinations ? Text.SettingsDeleteBackupTitleFuto : Text.SettingsDeleteBackupTitle;

    public string DeleteFutoHint => Model.HasBothDestinations ? Text.SettingsDeleteBackupHintFutoKeeps : Text.SettingsDeleteBackupHint;

    public string DeleteS3Title => Model.HasBothDestinations ? Text.SettingsDeleteBackupTitleStorage : Text.SettingsDeleteBackupTitle;

    public string DeleteS3Hint => Model.HasBothDestinations ? Text.SettingsDeleteBackupHintStorageKeeps : Text.SettingsDeleteBackupHintStorage;

    public string SimultaneousUploadsHint => Model.HasBothDestinations ? Text.SettingsSimultaneousUploadsBothHint : BacksUpOnlyToS3 ? Text.SettingsSimultaneousUploadsStorageHint : Text.SettingsSimultaneousUploadsHint;

    public string UnlinkHint => Model.HasSession && Model.Config.S3 is not null ? Text.SettingsUnlinkHintBoth : BacksUpOnlyToS3 ? Text.SettingsUnlinkHintStorage : Text.SettingsUnlinkHint;

    public bool ShowsBackupOrder => Model.HasBothDestinations;

    public int BackupOrderIndex
    {
        get => DestinationOrders.All.ToList().IndexOf(Model.Config.BackupOrder);
        set
        {
            if (value < 0 || value == BackupOrderIndex) return;
            Model.SetDestinationOrder(DestinationOrders.All[value]);
        }
    }

    public string BandwidthNote => !Model.HasBothDestinations ? Text.SettingsBandwidthNextBackup
        : Model.Config.BackupOrder.IsSequential() ? Text.SettingsBandwidthOneAfterAnother
        : Text.SettingsBandwidthBoth;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasStorageError))]
    public partial string? StorageError { get; private set; }

    public bool HasStorageError => StorageError is not null;

    public bool LaunchAtLogin
    {
        get => Model.LaunchAtLogin;
        set => Model.LaunchAtLogin = value;
    }

    public bool FailureNotifications
    {
        get => Model.Config.SendsFailureNotifications;
        set => Model.SetFailureNotifications(value);
    }

    public bool KeepAwake
    {
        get => Model.Config.KeepsAwake;
        set => Model.SetKeepAwake(value);
    }

    private BackupConditions Conditions => Model.Config.BackupConditions;

    public bool OnlyOnPower
    {
        get => Conditions.Power;
        set => Model.SetBackupConditions(Conditions with { Power = value });
    }

    public bool OnlyOnEthernet
    {
        get => Conditions.Ethernet;
        set => Model.SetBackupConditions(Conditions with { Ethernet = value });
    }

    public bool NotOnMeteredConnection
    {
        get => Conditions.UnmeteredConnection;
        set => Model.SetBackupConditions(Conditions with { UnmeteredConnection = value });
    }

    public bool OnlyWithDisplay
    {
        get => Conditions.ExternalDisplay;
        set => Model.SetBackupConditions(Conditions with { ExternalDisplay = value });
    }

    private IReadOnlyList<UsbDevice> UsbDevices => UsbDeviceChoices.For(Conditions.UsbDevice, Model.AttachedUsbDevices);

    public IReadOnlyList<string> UsbLabels => [Text.SettingsUsbOff, .. UsbDevices.Select(device => UsbDeviceChoices.Label(device, UsbDevices, Model.AttachedUsbDevices))];

    public int UsbIndex
    {
        get => Conditions.UsbDevice is { } chosen ? UsbDevices.ToList().FindIndex(device => device.IsSameModel(chosen)) + 1 : 0;
        set
        {
            if (value < 0 || value == UsbIndex) return;
            Model.SetBackupConditions(Conditions with { UsbDevice = value == 0 ? null : UsbDevices[value - 1] });
        }
    }

    public bool ShowsRunAnyway => Conditions.Required.Count > 0;

    public int RunAnywayIndex
    {
        get => Conditions.RunAnywayAfterDays is { } days ? BackupConditions.RunAnywayChoices.ToList().IndexOf(days) + 1 : 0;
        set
        {
            if (value < 0 || value == RunAnywayIndex) return;
            Model.SetBackupConditions(Conditions with { RunAnywayAfterDays = value == 0 ? null : BackupConditions.RunAnywayChoices[value - 1] });
        }
    }

    public string WaitingText => Model.WaitingFor.Count > 0 ? BackupCondition.WaitingText(Model.WaitingFor) + "." : string.Empty;

    public bool IsWaiting => Model.WaitingFor.Count > 0;

    public string LimitText => UploadLimit.Text(Model.Config.Throttle.BytesPerSec);

    public bool HasUploadLimit => Model.Config.Throttle.BytesPerSec > 0;

    private QuietHours? Quiet => QuietHours.Parse(Model.Config.Throttle.QuietHours);

    public bool FullSpeedAtNight
    {
        get => Quiet is not null;
        set => quietHoursSave = ApplyQuietHoursAsync(value);
    }

    public bool ShowsQuietHours => HasUploadLimit && Quiet is not null;

    public TimeSpan QuietStart
    {
        get
        {
            var start = (Quiet ?? QuietHours.Default).Start;
            return new TimeSpan(start.Hour, start.Minute, 0);
        }

        set => quietHoursSave = ApplyQuietHoursAsync(true, start: value);
    }

    public TimeSpan QuietEnd
    {
        get
        {
            var end = (Quiet ?? QuietHours.Default).End;
            return new TimeSpan(end.Hour, end.Minute, 0);
        }

        set => quietHoursSave = ApplyQuietHoursAsync(true, end: value);
    }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasQuietError))]
    public partial string? QuietError { get; private set; }

    public bool HasQuietError => QuietError is not null;

    public bool HasUnsavedQuietHours() => HasQuietError || !quietHoursSave.IsCompleted;

    public Task WaitForQuietHoursAsync() => quietHoursSave;

    public Task WaitForRetentionAsync() => presetSave;

    public int RetentionIndex
    {
        get
        {
            if (Model.RetentionFollowsWriteOnce) return Array.IndexOf(RetentionPresets.All, RetentionPreset.Never);
            return !editingCustomRetention && RetentionPresets.Matching(shownRetentionDuringSave ?? Model.Config.SnapshotRetention) is { } preset
                ? Array.IndexOf(RetentionPresets.All, preset)
                : RetentionPresets.All.Length;
        }

        set
        {
            if (Model.RetentionFollowsWriteOnce || value < 0 || value == (requestedPresetIndex ?? RetentionIndex)) return;
            var selection = ++retentionSelection;
            if (value == RetentionPresets.All.Length)
            {
                requestedPresetIndex = null;
                shownRetentionDuringSave = null;
                editingCustomRetention = true;
                NotifyChanges();
                return;
            }

            shownRetentionDuringSave ??= Model.Config.SnapshotRetention;
            requestedPresetIndex = value;
            _ = ChoosePresetAsync(RetentionPresets.All[value].Retention(), selection);
        }
    }

    public bool IsEditingCustomRetention => RetentionIndex == RetentionPresets.All.Length;

    public string RetentionDescription => Model.RetentionFollowsWriteOnce ? Text.SettingsRetentionWriteOnce : Model.Config.SnapshotRetention.Summary + ".";

    public bool CanChangeRetention => !Model.RetentionFollowsWriteOnce;

    public string WriteOnceTitle => IsS3On ? Text.SettingsWriteOnceFuto : Text.SettingsWriteOnce;

    public string WriteOnceHint => IsS3On ? Text.SettingsWriteOnceFutoHint : Text.SettingsWriteOnceHint;

    public bool IsWriteOnce
    {
        get => Model.Config.IsWriteOnce;
        set
        {
            if (value != Model.Config.IsWriteOnce)
            {
                _ = ChangeWriteOnceAsync(value);
            }
        }
    }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(WriteOnceText))]
    [NotifyPropertyChangedFor(nameof(HasWriteOnceText))]
    public partial string? WriteOnceError { get; private set; }

    public string WriteOnceText => Model.WaitingForWriteOnceOff ? Text.SettingsWriteOnceWaiting : WriteOnceError ?? string.Empty;

    public bool HasWriteOnceText => WriteOnceText.Length > 0;

    private int SupportRunsRemaining => Model.Config.SupportModeRunsRemaining ?? 0;

    public int SupportRunsIndex
    {
        get => Array.FindLastIndex(SupportRunChoices, runs => runs <= SupportRunsRemaining);
        set
        {
            if (value < 0 || value == SupportRunsIndex) return;
            Model.SetSupportMode(SupportRunChoices[value], SupportShares, SupportIncludesNames);
        }
    }

    public bool SupportIncludesNames
    {
        get => Model.Config.SupportModeIncludesPaths == true;
        set => Model.SetSupportMode(SupportRunsRemaining, SupportShares, value);
    }

    public bool SupportShares
    {
        get => Model.Config.SupportModeShareWithFuto == true;
        set => Model.SetSupportMode(SupportRunsRemaining, value, SupportIncludesNames);
    }

    public bool ShowsSupportNames => SupportRunsRemaining > 0;

    public bool ShowsSupportShare => SupportRunsRemaining > 0 && Model.Account?.StreamsSupportLogs == true;

    public IReadOnlyList<string> UploadLabels =>
        [Model.AutomaticConnections is { } automatic ? string.Format(CultureInfo.CurrentCulture, Text.SettingsAutomaticWith, automatic) : Text.SettingsAutomatic, .. ParallelismLabels.Skip(1)];

    public int UploadConnectionsIndex
    {
        get => IndexOf(Model.Config.UploadConnections);
        set
        {
            if (value >= 0 && value != UploadConnectionsIndex)
            {
                Model.SetUploadConnections(ChoiceAt(value));
            }
        }
    }

    public int ReadConcurrencyIndex
    {
        get => IndexOf(Model.Config.ReadConcurrency);
        set
        {
            if (value >= 0 && value != ReadConcurrencyIndex)
            {
                Model.SetReadConcurrency(ChoiceAt(value));
            }
        }
    }

    public string TelemetryStatus => Model.Config.TelemetryConsentedAt is { } at
        ? string.Format(CultureInfo.CurrentCulture, Text.SettingsTelemetryAgreed, Core.Util.Format.Absolute(at))
        : Text.SettingsTelemetry;

#if DEBUG
    private static string UnavailableVersionFormat => Text.SettingsVersionDevelopment;
#else
    private static string UnavailableVersionFormat => Text.SettingsVersion;
#endif

    public string VersionText => updater switch
    {
        { IsAvailable: false } => string.Format(CultureInfo.CurrentCulture, UnavailableVersionFormat, Model.AppVersion),
        { ReadyVersion: { } ready } => string.Format(CultureInfo.CurrentCulture, Text.SettingsUpdateReady, ready),
        _ => string.Format(CultureInfo.CurrentCulture, Text.SettingsVersionUpdating, Model.AppVersion),
    };

    public bool UpdatesAvailable => updater.IsAvailable;

    public bool UpdatesUnavailable => !UpdatesAvailable;

    public bool AutomaticUpdateChecks
    {
        get => Model.Config.AutomaticUpdateChecks == true;
        set => Model.SetAutomaticUpdateChecks(value);
    }

    public bool CanCheckForUpdates => !updater.IsChecking;

    public bool CanChangeRecoveryKey => Model.CanChangeRecoveryKey;

    public string RecoveryKeyChangeBlocker => Model.RecoveryKeyChangeBlocker ?? string.Empty;

    public bool IsRecoveryKeyChangeBlocked => Model.RecoveryKeyChangeBlocker is not null;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsKeyRevealed))]
    [NotifyPropertyChangedFor(nameof(IsKeyHidden))]
    public partial string? RevealedKey { get; private set; }

    public bool IsKeyRevealed => RevealedKey is not null;

    public bool IsKeyHidden => RevealedKey is null;

    public bool AllowsServerSelection => Model.AllowsServerSelection;

    public bool IsResetting => Model.IsResetting;

    public bool IsNotResetting => !Model.IsResetting;

    private string PrimaryName => Model.Config.For(Model.PrimaryDestination).ServerName();

    public string StorageText => Model.RepositorySize is { } size
        ? string.Format(CultureInfo.CurrentCulture, Model.RepositorySizeEstimated ? Text.SettingsStoredOnEstimated : Text.SettingsStoredOnSized, Core.Util.Format.Bytes(size), PrimaryName)
        : string.Format(CultureInfo.CurrentCulture, Text.SettingsStoredOn, PrimaryName);

    public IReadOnlyList<RepositoryItem> OtherDevices => Model.OtherDevices.Select(repository => new RepositoryItem(repository, false, null)).ToList();

    public bool HasOtherDevices => Model.OtherDevices.Count > 0;

    public Uri AccountUrl => Model.Config.IsProductionServer ? new Uri("https://futo.cloud/") : new Uri(Model.Config.ServerUrl.GetLeftPart(UriPartial.Authority));

    public void HideRecoveryKey() => recoveryKey.Hide(key => RevealedKey = key);

    public void HideRecoveryKeyOnDeactivate() => recoveryKey.Hide(key => RevealedKey = key, deactivating: true);

    protected override void OnModelChanged()
    {
        Name?.Refresh();
        Limit?.Refresh();
        if (Model.Config.SnapshotRetention != loadedRetention)
        {
            loadedRetention = Model.Config.SnapshotRetention;
            if (editingCustomRetention && !presetSave.IsCompleted) Retention?.RefreshDirty();
            else Retention?.Refresh();
        }

        if (!Model.SignedIn || !Model.HasMasterKey)
        {
            HideRecoveryKey();
        }
    }

    protected override void OnPropertyChanged(PropertyChangedEventArgs e)
    {
        base.OnPropertyChanged(e);
        if (e.PropertyName == nameof(UsbLabels))
        {
            OnPropertyChanged(nameof(UsbIndex));
        }
        else if (e.PropertyName == nameof(UploadLabels))
        {
            OnPropertyChanged(nameof(UploadConnectionsIndex));
        }
    }

    [RelayCommand]
    private Task RevealRecoveryKeyAsync() => recoveryKey.ReadAsync(Model, key => RevealedKey = key);

    [RelayCommand]
    private async Task ChangeRecoveryKeyAsync()
    {
        await dialogs.ShowChangeRecoveryKeyAsync();
        HideRecoveryKey();
    }

    [RelayCommand]
    private async Task EditS3StorageAsync()
    {
        StorageError = null;
        await dialogs.ShowS3StorageAsync();
    }

    [RelayCommand]
    private Task SignInToFutoAsync()
    {
        StorageError = null;
        return Model.StartLoginAsync();
    }

    [RelayCommand]
    private void SetUpFuto()
    {
        StorageError = null;
        StorageError = Model.BackUpToFuto();
    }

    [RelayCommand]
    private async Task StopFutoAsync()
    {
        StorageError = null;
        if (!await ConfirmStopAsync(BackupDestination.Futo)) return;
        StorageError = Model.StopBackingUpToFuto();
    }

    [RelayCommand]
    private async Task StopS3Async()
    {
        StorageError = null;
        if (!await ConfirmStopAsync(BackupDestination.S3)) return;
        StorageError = Model.RemoveS3Storage();
    }

    private Task<bool> ConfirmStopAsync(BackupDestination destination)
    {
        var other = Model.Destinations.Where(other => other != destination).Cast<BackupDestination?>().FirstOrDefault();
        return dialogs.ConfirmAsync(
            string.Format(CultureInfo.CurrentCulture, Text.StorageStopTitle, destination.InSentence()),
            other is { } kept ? string.Format(CultureInfo.CurrentCulture, Text.StorageStopBody, kept.InSentence()) : Text.StorageStopLastBody,
            Text.StorageStop,
            Text.CommonCancel);
    }

    [RelayCommand]
    private void OpenAccount() => browser.Open(AccountUrl);

    [RelayCommand]
    private void OpenHelp() => browser.Open(Links.Help);

    [RelayCommand]
    private void GetSupport() => browser.Open(Links.Support);

    [RelayCommand]
    private void ReportIssue() => browser.Open(Links.Issues);

    [RelayCommand]
    private Task ViewLicencesAsync() => dialogs.ShowLicencesAsync();

    [RelayCommand]
    private Task CheckForUpdatesAsync() => updater.CheckNowAsync();

    [RelayCommand]
    private Task UnlinkAsync() => dialogs.ShowUnlinkAsync();

    [RelayCommand]
    private Task DeleteBackupAsync() => dialogs.ShowDeleteBackupAsync(BackupDestination.Futo);

    [RelayCommand]
    private Task DeleteS3BackupAsync() => dialogs.ShowDeleteBackupAsync(BackupDestination.S3);

    private async Task<string?> ApplyLimitAsync(string text)
    {
        try
        {
            var bytesPerSecond = UploadLimit.BytesPerSecond(text);
            return await Model.SetThrottleAsync(throttle => throttle with { BytesPerSec = bytesPerSecond });
        }
        catch (UploadLimitException error)
        {
            return error.Message;
        }
    }

    private async Task ApplyQuietHoursAsync(bool enabled, TimeSpan? start = null, TimeSpan? end = null)
    {
        try
        {
            QuietError = await Model.SetThrottleAsync(throttle =>
            {
                if (!enabled) return throttle with { QuietHours = string.Empty };

                var current = QuietHours.Parse(throttle.QuietHours) ?? QuietHours.Default;
                var from = start is { } newStart ? new ClockTime(newStart.Hours, newStart.Minutes) : current.Start;
                var to = end is { } newEnd ? new ClockTime(newEnd.Hours, newEnd.Minutes) : current.End;
                return throttle with { QuietHours = new QuietHours(from, to).Text };
            });
        }
        catch (QuietHoursException error)
        {
            QuietError = error.Message;
        }
    }

    private async Task ChoosePresetAsync(SnapshotRetention preset, int selection)
    {
        var previous = presetSave;
        var completed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        presetSave = completed.Task;
        try
        {
            await previous;
            var error = await RequestRetentionAsync(preset, selection);
            if (selection != retentionSelection || error is not null || Model.RetentionFollowsWriteOnce || Model.Config.SnapshotRetention != preset) return;
            editingCustomRetention = false;
            Retention.Load();
        }
        finally
        {
            completed.SetResult();
            if (selection == retentionSelection)
            {
                requestedPresetIndex = null;
                shownRetentionDuringSave = null;
                NotifyChanges();
                OnPropertyChanged(nameof(RetentionIndex));
            }
        }
    }

    private async Task<string?> RequestCustomRetentionAsync(SnapshotRetention retention)
    {
        var selection = retentionSelection;
        await presetSave;
        return await RequestRetentionAsync(retention, selection);
    }

    private async Task<string?> RequestRetentionAsync(SnapshotRetention retention, int selection)
    {
        if (selection != retentionSelection || Model.RetentionFollowsWriteOnce || retention == Model.Config.SnapshotRetention) return null;

        if (retention.MayDeleteMoreThan(Model.Config.SnapshotRetention))
        {
            var confirmed = await dialogs.ConfirmAsync(
                Text.SettingsDeleteMoreTitle,
                string.Format(CultureInfo.CurrentCulture, Text.SettingsDeleteMoreBody, retention.Summary),
                Text.SettingsDeleteOldSnapshotsButton,
                Text.CommonCancel,
                ConfirmKind.Destructive);
            if (!confirmed || selection != retentionSelection) return null;
        }

        return await Model.SetRetentionAsync(retention);
    }

    private async Task ChangeWriteOnceAsync(bool on)
    {
        WriteOnceError = null;
        if (on)
        {
            var confirmed = IsS3On
                ? await dialogs.ConfirmAsync(Text.SettingsWriteOnceConfirmTitleFuto, Text.SettingsWriteOnceConfirmBodyFuto, Text.SettingsWriteOnceTurnOn, Text.CommonCancel, ConfirmKind.Destructive)
                : await dialogs.ConfirmAsync(Text.SettingsWriteOnceConfirmTitle, Text.SettingsWriteOnceConfirmBody, Text.SettingsWriteOnceTurnOn, Text.CommonCancel, ConfirmKind.Destructive);
            WriteOnceError = confirmed ? await Model.EnableWriteOnceAsync() : null;
        }
        else
        {
            WriteOnceError = await Model.DisableWriteOnceAsync();
        }

        OnPropertyChanged(nameof(IsWriteOnce));
    }

    private static int IndexOf(int? choice) => choice is { } value ? Array.IndexOf(AppConfig.ParallelismChoices, value) + 1 : 0;

    private static int? ChoiceAt(int index) => index <= 0 ? null : AppConfig.ParallelismChoices[index - 1];
}
