using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Presentation.ViewModels;

public enum AppStage
{
    Launching,
    TelemetryConsent,
    Welcome,
    RecoveryKey,
    Onboarding,
    Main,
}

public sealed record RepositoryItem(RemoteRepository Repository, bool IsThisPc, StoredKeyCheck? KeyCheck, StoredKeyCheck? EnteredKeyCheck = null)
{
    public string Name => Repository.Name;

    public string Detail => Repository.LastBackup is { } last
        ? $"{Format.Bytes(Repository.SizeBytes)} · {Format.Relative(last)}"
        : $"{Format.Bytes(Repository.SizeBytes)} · {Text.FlowNoBackupsYet}";

    public bool HasStoredKey => KeyCheck == StoredKeyCheck.Opens;

    public string EnteredKeyText => EnteredKeyCheck switch
    {
        StoredKeyCheck.Opens => Text.FlowEnteredKeyOpens,
        StoredKeyCheck.DoesNotOpen => Text.FlowEnteredKeyDoesNotOpen,
        StoredKeyCheck.Checking => Text.FlowEnteredKeyChecking,
        StoredKeyCheck.Unknown => Text.FlowEnteredKeyUnknown,
        _ => string.Empty,
    };

    public bool HasEnteredKeyCheck => EnteredKeyCheck is not null;
}

public sealed record CodeCharacter(string Character)
{
    public bool IsSeparator => Character == "-";

    public bool IsLetter => !IsSeparator;
}

public sealed record StepItem(string Title, int Index, int Current)
{
    public string Number => (Index + 1).ToString(CultureInfo.CurrentCulture);

    public bool ShowsConnector => Index > 0;

    public bool IsReached => Index <= Current;

    public bool IsUpcoming => !IsReached;

    public bool IsDone => Index < Current;

    public bool IsCurrent => Index == Current;

    public bool IsNotCurrent => !IsCurrent;
}

public sealed record ChosenFolder(string Name, string Path, string SizeText)
{
    public string RemoveLabel => string.Format(CultureInfo.CurrentCulture, Text.OverviewStopBackingUp, Path);
}

public sealed partial class BundleChoice(BundleItem bundle) : ObservableObject
{
    public BundleItem Bundle => bundle;

    [ObservableProperty]
    public partial bool IsChosen { get; set; }
}

public sealed partial class FlowViewModel : ModelViewModel
{
    private readonly IKnownFolders known;
    private readonly IPickers pickers;
    private readonly IDialogs dialogs;
    private readonly IClipboard clipboard;
    private readonly IBrowser browser;
    private readonly IUpdater updater;
    private readonly IAppShell shell;
    private readonly ISkippedMounts mounts;
    private readonly Dictionary<string, FolderSize> sizes;
    private readonly List<string> chosenFolders = [];
    private CancellationTokenSource? sizing;
    private int bundleSelection;
    private string? folderExclusionError;
    private string? shownSaveKey;
    private RecoveryKeyStep? saveKeyReadFor;
    private RecoveryKeyStep? saveKeyReading;
    private RecoveryKeyStep? entryErrorStep;
    private int chosenRetentionIndex = Array.IndexOf(RetentionPresets.All, RetentionPresets.Standard);

    public FlowViewModel(AppModel model, IKnownFolders known, IPickers pickers, IDialogs dialogs, IClipboard clipboard, IBrowser browser, IUpdater updater, IAppShell shell, ISkippedMounts? mounts = null)
        : base(model)
    {
        this.mounts = mounts ?? new NoSkippedMounts();
        this.known = known;
        this.pickers = pickers;
        this.dialogs = dialogs;
        this.clipboard = clipboard;
        this.browser = browser;
        this.updater = updater;
        this.shell = shell;
        CheckForUpdates = updater.AutomaticChecksByDefault;
        sizes = new Dictionary<string, FolderSize>(Style.Comparer);
        Func<string, bool>? isDirectory = UsesAsyncFolderSelection ? _ => true : null;
        Bundles = FolderBundles.All.Select(bundle => new BundleChoice(new BundleItem(bundle, new FolderSelection(known, Style, bundle, isDirectory).Paths))).ToList();
        _ = ChooseBundleAsync(Bundles[1]);
        ReadSaveKeyOnEntry();
        S3Form = new S3StorageFormViewModel(model, Text.CommonBack, Text.CommonContinue, () => IsChoosingS3 = false, () => IsChoosingS3 = false);
    }

    public static IReadOnlyList<string> RetentionLabels =>
        [Text.RetentionKeep15Days, Text.RetentionKeep30Days, Text.RetentionKeep60Days, Text.RetentionKeep90Days, Text.RetentionLatestTwoBackups, Text.RetentionForever];

    public AppStage Stage => StageOf(Model);

    public bool IsLaunching => Stage == AppStage.Launching && Model.SessionLoadFailure is null;

    public bool ShowsContent => !IsLaunching;

    public bool IsTelemetryConsent => Stage == AppStage.TelemetryConsent;

    public bool IsWelcome => Stage == AppStage.Welcome;

    public bool ShowsSteps => Stage is AppStage.RecoveryKey or AppStage.Onboarding;

    public bool AllowsServerSelection => Model.AllowsServerSelection;

    public S3StorageFormViewModel S3Form { get; }

    [ObservableProperty]
    public partial bool IsChoosingS3 { get; private set; }

    public bool ShowsLoginState => !IsChoosingS3;

    public bool UsesS3 => Model.SetupDestination == BackupDestination.S3;

    public string ContinueExistingSubtitle => UsesS3 ? Text.FlowContinueExistingS3Subtitle : Text.FlowContinueExistingSubtitle;

    public bool AreBackupsOff => Model.Config.OnboardingCompletedAt is not null;

    public bool IsSignedInWithoutBackups => Model.HasSession;

    public bool IsSignedOutOnWelcome => !Model.HasSession;

    public string WelcomeSignedInText => string.Format(CultureInfo.CurrentCulture, Text.WelcomeSignedInAs, Model.Account?.Email ?? Text.StorageYourAccount);

    public bool IsLoginIdle => Model.Login is LoginState.Idle;

    public bool IsLoginWaiting => Model.Login is LoginState.Waiting;

    public bool IsLoginFinishing => Model.Login is LoginState.Finishing;

    public bool IsLoginFailed => Model.Login is LoginState.Failed;

    public string LoginError => Model.Login is LoginState.Failed failed ? failed.Message : string.Empty;

    public IReadOnlyList<CodeCharacter> Code => Model.Login is LoginState.Waiting waiting
        ? waiting.UserCode.Select(character => new CodeCharacter(character.ToString())).ToList()
        : [];

    public string CodeName => Model.Login is LoginState.Waiting waiting ? string.Format(CultureInfo.CurrentCulture, Text.FlowDeviceCodeName, waiting.UserCode) : Text.FlowDeviceCode;

    private bool InRecovery => Stage == AppStage.RecoveryKey;

    private RecoveryKeyStep? KeyStep => Model.RecoveryKeyStep;

    public bool IsSaveStep => InRecovery && KeyStep is RecoveryKeyStep.Save;

    public bool IsConfirmStep => InRecovery && KeyStep is RecoveryKeyStep.Confirm;

    public bool IsChooseStep => InRecovery && KeyStep is RecoveryKeyStep.ChooseRepository;

    public bool IsEntryStep => InRecovery && KeyStep is RecoveryKeyStep.ImportKey or RecoveryKeyStep.RepositoryKey or RecoveryKeyStep.NewBackupKey;

    [ObservableProperty]
    public partial int OnboardingIndex { get; private set; }

    public bool IsFoldersStep => Stage == AppStage.Onboarding && OnboardingIndex == 0;

    public bool IsReadyStep => Stage == AppStage.Onboarding && OnboardingIndex == 1;

    public bool ShowsStepIndicator => Stage == AppStage.Onboarding || (InRecovery && !Model.IsRecoveringLostKey && !Model.IsSettingUpAnother && !AsksForEarlierKey);

    private bool AsksForEarlierKey => KeyStep is RecoveryKeyStep.ImportKey { EarlierKeyOf: not null };

    public IReadOnlyList<StepItem> Steps => Stage == AppStage.Onboarding
        ? StepsFor([Text.CommonFolders, Text.FlowStepReady], OnboardingIndex)
        : StepsFor([Text.FlowSignInTitle, Text.FlowStepSaveKey, Text.CommonConfirm], KeyStep is RecoveryKeyStep.Save ? 1 : 2);

    public string SaveKey => IsSaveStep && saveKeyReading is null ? shownSaveKey ?? string.Empty : string.Empty;

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(SaveContinueCommand))]
    public partial bool Saved { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasSaveError))]
    public partial string? SaveError { get; private set; }

    public bool HasSaveError => SaveError is not null;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasSaveKeyError))]
    public partial string? SaveKeyError { get; private set; }

    public bool HasSaveKeyError => SaveKeyError is not null;

    public string ConfirmDraft
    {
        get;
        set
        {
            if (SetProperty(ref field, value))
            {
                IsConfirmMismatch = false;
                OnPropertyChanged(nameof(ConfirmHint));
            }
        }
    } = string.Empty;

    public string ConfirmHint => KeyHint(ConfirmDraft);

    [ObservableProperty]
    public partial bool IsConfirmMismatch { get; private set; }

    public string EntryTitle => KeyStep switch
    {
        RecoveryKeyStep.RepositoryKey => Text.FlowEnterItsKey,
        RecoveryKeyStep.NewBackupKey => Text.FlowStartNewBackupTitle,
        RecoveryKeyStep.ImportKey { EarlierKeyOf: not null } => Text.FlowEnterEarlierKeyTitle,
        _ => Text.FlowEnterYourKey,
    };

    public string EntrySubtitle => KeyStep switch
    {
        RecoveryKeyStep.RepositoryKey chosen => string.Format(CultureInfo.CurrentCulture, Text.FlowEnterKeySavedFor, chosen.Repository.Name),
        RecoveryKeyStep.NewBackupKey => Text.FlowNewBackupKeySubtitle,
        RecoveryKeyStep.ImportKey { EarlierKeyOf: not null } => Text.FlowEnterEarlierKeySubtitle,
        _ => Text.ErrorMissingKey,
    };

    public string EntryActionLabel => KeyStep switch
    {
        RecoveryKeyStep.RepositoryKey => Text.FlowContinueThisBackup,
        RecoveryKeyStep.NewBackupKey => Text.FlowStartNewBackup,
        _ => Text.FlowUseThisKey,
    };

    public bool ShowsEntryBack => KeyStep is not RecoveryKeyStep.ImportKey || Model.SignedIn || AsksForEarlierKey;

    public string EntryDraft
    {
        get;
        set
        {
            if (SetProperty(ref field, value))
            {
                EntryError = null;
                OnPropertyChanged(nameof(EntryHint));
            }
        }
    } = string.Empty;

    public string EntryHint => KeyHint(EntryDraft);

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasEntryError))]
    public partial string? EntryError { get; private set; }

    public bool HasEntryError => EntryError is not null;

    public IReadOnlyList<RepositoryItem> Repositories => KeyStep is RecoveryKeyStep.ChooseRepository choose
        ? choose.Repositories.Select(repository => new RepositoryItem(
            repository,
            string.Equals(repository.Name, Model.Config.Host, StringComparison.OrdinalIgnoreCase),
            Model.StoredKeyChecks.TryGetValue(repository.Id, out var check) ? check : null,
            Model.EnteredKeyChecks.TryGetValue(repository.Id, out var entered) ? entered : null)).OrderByDescending(item => item.IsThisPc).ToList()
        : [];

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasChooseError))]
    public partial string? ChooseError { get; private set; }

    public bool HasChooseError => ChooseError is not null;

    public IReadOnlyList<BundleChoice> Bundles { get; }

    [ObservableProperty]
    public partial IReadOnlyList<ChosenFolder> ChosenFolders { get; private set; } = [];

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(FolderError), nameof(HasFolderError))]
    public partial bool ShowsFolderError { get; private set; }

    public string? FolderError => folderExclusionError ?? (ShowsFolderError ? Text.FlowChooseAtLeastOneFolder : null);

    public bool HasFolderError => FolderError is not null;

    public string ChoiceTotal => FolderSizer.TotalText(chosenFolders.Select(SizeOf));

    public string ReadyFolders => chosenFolders.Count == 1 ? Text.FlowOneFolder : string.Format(CultureInfo.CurrentCulture, Text.FlowFolders, chosenFolders.Count);

    public string ReadyFolderList => string.Join(", ", chosenFolders);

    public string ReadySchedule => Model.Config.Schedule.Summary;

    public bool CanChooseRetention => !Model.RetentionFollowsWriteOnce;

    public int RetentionIndex
    {
        get => CanChooseRetention ? chosenRetentionIndex : Array.IndexOf(RetentionPresets.All, RetentionPreset.Never);
        set
        {
            if (!CanChooseRetention || value == chosenRetentionIndex) return;
            chosenRetentionIndex = value;
            NotifyChanges();
        }
    }

    private RetentionPreset ChosenRetention => RetentionPresets.All[Math.Max(0, RetentionIndex)];

    public string RetentionEffect => !CanChooseRetention
        ? Text.SettingsRetentionWriteOnce
        : (ChosenRetention.Retention().IsKeepAll ? Text.FlowRetentionKeepsEverything : Text.FlowRetentionDeletesOlder) + " " + Text.FlowRetentionCustomRules;

    [ObservableProperty]
    public partial bool OpenAtLogin { get; set; } = true;

    [ObservableProperty]
    public partial bool CheckForUpdates { get; set; }

    public bool UpdatesAvailable => updater.IsAvailable;

    private PathStyle Style => Model.Desktop.PathStyle;

    public static AppStage StageOf(AppModel model)
    {
        if (!model.SessionLoaded) return AppStage.Launching;
        if (model.Config.TelemetryConsentedAt is null) return AppStage.TelemetryConsent;
        if (model.SignedIn && model.RecoveryKeyStep is RecoveryKeyStep.ImportKey) return AppStage.RecoveryKey;
        if (model.IsSettingUpAnother && model.RecoveryKeyStep is not null) return AppStage.RecoveryKey;
        if (model.SignedIn) return model.NeedsOnboarding ? AppStage.Onboarding : AppStage.Main;
        return model.RecoveryKeyStep is null ? AppStage.Welcome : AppStage.RecoveryKey;
    }

    public static string KeyHint(string input)
    {
        var count = RepositoryKeys.HexDigitCount(input);
        return count == RepositoryKeys.MasterKeyLength ? Text.FlowKeyLooksGood : string.Format(CultureInfo.CurrentCulture, Text.FlowKeyHint, count);
    }

    public bool GoBack()
    {
        if (IsWelcome && IsChoosingS3)
        {
            IsChoosingS3 = S3Form.IsBusy;
        }
        else if (IsWelcome && IsLoginWaiting)
        {
            Model.CancelLogin();
        }
        else if (IsConfirmStep)
        {
            Model.ShowRecoveryKeyStep(new RecoveryKeyStep.Save());
        }
        else if (IsReadyStep)
        {
            OnboardingIndex = 0;
        }
        else
        {
            return false;
        }

        return true;
    }

    private void ReadSaveKeyOnEntry()
    {
        if (!IsSaveStep)
        {
            saveKeyReadFor = null;
            saveKeyReading = null;
            SaveKeyError = null;
            return;
        }

        if (ReferenceEquals(saveKeyReadFor, KeyStep) || ReferenceEquals(saveKeyReading, KeyStep)) return;
        _ = ReadSaveKeyAsync(KeyStep);
    }

    private async Task ReadSaveKeyAsync(RecoveryKeyStep? step)
    {
        saveKeyReading = step;
        SaveContinueCommand.NotifyCanExecuteChanged();
        var (key, failure) = await Model.ReadRecoveryKeyAsync().ConfigureAwait(false);
        Model.Post(() => ShowSaveKey(step, key, failure));
    }

    private void ShowSaveKey(RecoveryKeyStep? step, string? key, string? failure)
    {
        if (!ReferenceEquals(saveKeyReading, step)) return;
        saveKeyReading = null;
        SaveKeyError = failure;
        if (key is not null)
        {
            saveKeyReadFor = step;
        }

        if (key != shownSaveKey)
        {
            shownSaveKey = key;
            Saved = false;
            ConfirmDraft = string.Empty;
            EntryDraft = string.Empty;
        }

        SaveContinueCommand.NotifyCanExecuteChanged();
        NotifyDerivedChanges();
    }

    protected override void OnModelChanged()
    {
        ReadSaveKeyOnEntry();
        ClearEntryErrorOnStepChange();

        if (IsFoldersStep && sizing is null)
        {
            MeasureFolders();
        }
        else if (!IsFoldersStep && sizing is not null)
        {
            StopMeasuring();
        }
    }

    private void ClearEntryErrorOnStepChange()
    {
        if (ReferenceEquals(entryErrorStep, KeyStep)) return;
        entryErrorStep = KeyStep;
        EntryError = null;
    }

    partial void OnOnboardingIndexChanged(int value) => NotifyChanges();

    partial void OnIsChoosingS3Changed(bool value) => NotifyChanges();

    private static List<StepItem> StepsFor(string[] titles, int current) => titles.Select((title, index) => new StepItem(title, index, current)).ToList();

    private FolderSize SizeOf(string path) => sizes.GetValueOrDefault(path) ?? new FolderSize.Calculating();

    private void ShowChoices()
    {
        ChosenFolders = chosenFolders.Select(path => new ChosenFolder(
            Style.PathEquals(Style.TrimTrailingSeparators(path), Style.TrimTrailingSeparators(known.Home)) ? Text.FlowEntireUserFolder : Style.FolderName(path),
            path,
            SizeOf(path).Text)).ToList();
        NotifyChanges();
    }

    private void MeasureFolders()
    {
        if (chosenFolders.Count > 0)
        {
            ShowsFolderError = false;
        }

        StopMeasuring();
        if (IsFoldersStep)
        {
            var cancellation = sizing = new CancellationTokenSource();
            var excludes = Model.Config.Excludes;
            foreach (var path in chosenFolders.Where(path => SizeOf(path) is FolderSize.Calculating).ToList())
            {
                sizes[path] = new FolderSize.Calculating();
                _ = MeasureAsync(path, excludes, cancellation.Token);
            }
        }

        ShowChoices();
    }

    private async Task MeasureAsync(string path, IReadOnlyList<string> excludes, CancellationToken cancellation)
    {
        var style = Style;
        FolderSize size;
        try
        {
            var skipped = await mounts.FindAsync([path], cancellation).ConfigureAwait(false);
            size = await Task.Run(() => FolderSizer.Measure(path, excludes, skipped.Select(unit => unit.Path).ToList(), style, cancellation), cancellation).ConfigureAwait(false);
        }
        catch (Exception)
        {
            size = new FolderSize.Unavailable();
        }

        Model.Post(() =>
        {
            if (cancellation.IsCancellationRequested) return;
            sizes[path] = size;
            ShowChoices();
        });
    }

    private void StopMeasuring()
    {
        sizing?.Cancel();
        sizing?.Dispose();
        sizing = null;
    }

    [RelayCommand]
    private void ConsentContinue() => Model.GrantTelemetryConsent();

    [RelayCommand]
    private void Quit() => shell.Quit();

    [RelayCommand]
    private Task SignInAsync() => Model.StartLoginAsync();

    [RelayCommand]
    private void CancelLogin() => Model.CancelLogin();

    [RelayCommand]
    private void ChooseS3()
    {
        S3Form.Load();
        IsChoosingS3 = true;
    }

    [RelayCommand]
    private Task TryAgainAsync()
    {
        if (!UsesS3) return Model.StartLoginAsync();
        Model.RetrySetup();
        return Task.CompletedTask;
    }

    public bool ShowsChooseAnotherStorage => Model.CanChooseAnotherStorage;

    [RelayCommand]
    private void ChooseAnotherStorage()
    {
        IsChoosingS3 = false;
        Model.ChooseAnotherStorage();
    }

    [RelayCommand]
    private void OpenBrowser()
    {
        if (Model.Login is LoginState.Waiting waiting)
        {
            browser.Open(waiting.Url);
        }
    }

    [RelayCommand]
    private void CopyCode()
    {
        if (Model.Login is LoginState.Waiting waiting)
        {
            clipboard.Copy(waiting.UserCode);
        }
    }

    private bool CanSaveContinue => Saved && shownSaveKey is not null && saveKeyReading is null;

    [RelayCommand(CanExecute = nameof(CanSaveContinue))]
    private void SaveContinue() => Model.ShowRecoveryKeyStep(new RecoveryKeyStep.Confirm());

    [RelayCommand]
    private void RetrySaveKey() => NotifyChanges();

    [RelayCommand]
    private async Task ExistingKeyAsync() => SaveError = await Model.ShowExistingBackupsAsync();

    [RelayCommand]
    private async Task ConfirmKeyAsync()
    {
        var step = KeyStep;
        var confirmed = await Model.ConfirmRecoveryKeyAsync(ConfirmDraft);
        if (ReferenceEquals(step, KeyStep))
        {
            IsConfirmMismatch = !confirmed;
        }
    }

    [RelayCommand]
    private void ViewKeyAgain() => Model.ShowRecoveryKeyStep(new RecoveryKeyStep.Save());

    [RelayCommand]
    private async Task EnterKeyAsync()
    {
        if (RepositoryKeys.NormalizedMasterKey(EntryDraft) is null)
        {
            EntryError = Text.FlowEnterKeyError;
            return;
        }

        var error = KeyStep switch
        {
            RecoveryKeyStep.RepositoryKey chosen => await Model.EnterRepositoryKeyAsync(EntryDraft, chosen.Repository),
            RecoveryKeyStep.NewBackupKey => await Model.StartNewBackupWithKeyAsync(EntryDraft),
            RecoveryKeyStep.ImportKey { EarlierKeyOf: not null } => await Model.EnterEarlierKeyAsync(EntryDraft),
            _ => await Model.ImportRecoveryKeyAsync(EntryDraft),
        };
        if (error is not null)
        {
            EntryError = error;
            return;
        }

        EntryDraft = string.Empty;
    }

    [RelayCommand]
    private void EntryBack()
    {
        switch (KeyStep)
        {
            case RecoveryKeyStep.RepositoryKey chosen:
                Model.ShowRecoveryKeyStep(new RecoveryKeyStep.ChooseRepository(chosen.Among));
                break;
            case RecoveryKeyStep.NewBackupKey { Repositories.Count: > 0 } fresh:
                Model.ShowRecoveryKeyStep(new RecoveryKeyStep.ChooseRepository(fresh.Repositories));
                break;
            case RecoveryKeyStep.ImportKey:
                EntryDraft = string.Empty;
                EntryError = null;
                Model.DismissRecoveryKeyEntry();
                break;
            default:
                Model.ShowRecoveryKeyStep(new RecoveryKeyStep.Save());
                break;
        }
    }

    [RelayCommand]
    private async Task ChooseRepositoryAsync(RepositoryItem item)
    {
        if (KeyStep is not RecoveryKeyStep.ChooseRepository choose) return;
        ChooseError = null;
        ChooseError = await Model.ChooseRepositoryAsync(item.Repository, choose.Repositories);
    }

    [RelayCommand]
    private async Task StartNewAsync()
    {
        if (KeyStep is not RecoveryKeyStep.ChooseRepository choose) return;
        ChooseError = await Model.StartNewBackupAsync(choose.Repositories);
    }

    [RelayCommand]
    private void ChooseBack()
    {
        if (Model.IsSettingUpAnother)
        {
            Model.CancelSettingUpAnother();
            return;
        }

        Model.ShowRecoveryKeyStep(new RecoveryKeyStep.Save());
    }

    private bool UsesAsyncFolderSelection => Model.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType;

    internal Task PendingBundle { get; private set; } = Task.CompletedTask;

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(FoldersContinueCommand))]
    public partial bool IsChoosingBundle { get; private set; }

    [RelayCommand(AllowConcurrentExecutions = true)]
    private Task ChooseBundleAsync(BundleChoice choice) => PendingBundle = ApplyBundleAsync(choice);

    private async Task ApplyBundleAsync(BundleChoice choice)
    {
        var selection = ++bundleSelection;
        foreach (var bundle in Bundles)
        {
            bundle.IsChosen = ReferenceEquals(bundle, choice);
        }

        try
        {
            var paths = choice.Bundle.Paths;
            string? exclusionError = null;
            IReadOnlyList<string> normalized;
            if (UsesAsyncFolderSelection)
            {
                IsChoosingBundle = true;
                chosenFolders.Clear();
                folderExclusionError = null;
                MeasureFolders();
                normalized = await Model.NormalizedFoldersAsync(paths.Where(Directory.Exists), error => exclusionError = error);
            }
            else
            {
                normalized = Model.NormalizedFolders(paths, error => exclusionError = error);
            }

            if (selection != bundleSelection) return;
            folderExclusionError = exclusionError;
            chosenFolders.Clear();
            chosenFolders.AddRange(normalized);
            MeasureFolders();
        }
        finally
        {
            if (selection == bundleSelection) IsChoosingBundle = false;
        }
    }

    [RelayCommand]
    private async Task ChooseOtherFoldersAsync()
    {
        var selection = PendingBundle;
        string? exclusionError = null;
        var normalized = await Model.NormalizedFoldersAsync(await pickers.PickFoldersAsync(), error => exclusionError = error);
        await selection;
        if (selection != PendingBundle || (normalized.Count == 0 && exclusionError is null)) return;
        folderExclusionError = exclusionError;
        var added = false;
        foreach (var path in normalized)
        {
            if (chosenFolders.Contains(path, Style.Comparer)) continue;
            chosenFolders.Add(path);
            added = true;
        }

        if (added)
        {
            MeasureFolders();
        }
        else
        {
            NotifyDerivedChanges();
        }
    }

    [RelayCommand]
    private void RemoveChosenFolder(ChosenFolder folder)
    {
        chosenFolders.RemoveAll(path => Style.PathEquals(path, folder.Path));
        ShowChoices();
    }

    private bool CanContinueWithFolders() => !IsChoosingBundle;

    [RelayCommand(CanExecute = nameof(CanContinueWithFolders))]
    private void FoldersContinue()
    {
        if (IsChoosingBundle) return;
        ShowsFolderError = chosenFolders.Count == 0;
        if (!ShowsFolderError)
        {
            OnboardingIndex = 1;
        }
    }

    [RelayCommand]
    private void ReadyBack() => OnboardingIndex = 0;

    [RelayCommand]
    private Task FinishNowAsync() => CompleteAsync(true);

    [RelayCommand]
    private Task FinishLaterAsync() => CompleteAsync(false);

    private async Task CompleteAsync(bool backUpNow)
    {
        var retention = ChosenRetention.Retention();
        var hostnames = Model.SnapshotsLoad == SnapshotsLoad.Loaded ? Model.Snapshots.Select(snapshot => snapshot.Hostname).ToList() : null;
        if (retention.MayDeleteResumedSnapshots(hostnames, Model.Config.Host))
        {
            var confirmed = await dialogs.ConfirmAsync(
                Text.FlowDeleteOldSnapshotsTitle,
                string.Format(CultureInfo.CurrentCulture, Text.FlowDeleteOldSnapshotsBody, retention.Summary),
                Text.SettingsDeleteOldSnapshotsButton,
                Text.CommonCancel,
                ConfirmKind.Destructive);
            if (!confirmed) return;
        }

        sizing?.Cancel();
        Model.LaunchAtLogin = OpenAtLogin;
        if (UpdatesAvailable)
        {
            Model.SetAutomaticUpdateChecks(CheckForUpdates);
        }

        OnboardingIndex = 0;
        Model.FinishOnboarding(chosenFolders.ToList(), ChosenRetention, backUpNow);
    }
}
