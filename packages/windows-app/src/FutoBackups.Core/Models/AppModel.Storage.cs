using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Models;

public sealed partial class AppModel
{
    public bool HasSavedS3Secret => StoredS3Secret() is not null;

    public bool CanChangeStorage => Activity is null && operationTask is null && !IsResetting && !BackupDeletion.IsRunning && !shuttingDown;

    public async Task<string?> CheckS3StorageAsync(S3StorageDraft draft)
    {
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        S3Storage storage;
        string secret;
        try
        {
            storage = draft.Storage();
            secret = draft.Secret(StoredS3Secret());
        }
        catch (S3SettingsException error)
        {
            return error.Message;
        }

        try
        {
            await engine.CheckS3Async(storage, secret);
            return null;
        }
        catch (Exception error)
        {
            return ErrorMessage.Text(error, storage.HostDisplayName) ?? error.Message;
        }
    }

    public string? UseS3Storage(S3StorageDraft draft)
    {
        if (!CanChangeStorage) return BusyText;
        S3Storage storage;
        try
        {
            storage = draft.Storage();
            account.Secrets.Set(SecretKey.S3SecretAccessKey, draft.Secret(StoredS3Secret()));
        }
        catch (S3SettingsException error)
        {
            return error.Message;
        }
        catch (Exception error)
        {
            var code = error is System.ComponentModel.Win32Exception windows ? windows.NativeErrorCode : error.HResult;
            return string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotUseCredentialManager, code);
        }

        var source = SnapshotSource;
        var previousRepository = Config.S3Repository?.RepositoryId;
        if (Config.S3?.DestinationKey != storage.DestinationKey)
        {
            sessionGeneration++;
        }

        UpdateConfig(config => config.UsingS3Storage(storage));
        if (Config.S3Repository?.RepositoryId != previousRepository && SnapshotSource == BackupDestination.S3)
        {
            Snapshots = [];
            SnapshotsLoad = SnapshotsLoad.NotLoaded;
        }

        RefreshSignedIn();
        if (Config.S3Repository?.RepositoryId is null)
        {
            SetupDestination = BackupDestination.S3;
            RetrySetup();
            return null;
        }

        ShowSnapshotSourceChange(source);
        if (SnapshotSource == BackupDestination.S3 && SnapshotsLoad == SnapshotsLoad.NotLoaded)
        {
            _ = RefreshSnapshotsAsync();
        }

        _ = RefreshStorageAsync();
        return null;
    }

    public string? RemoveS3Storage()
    {
        if (Config.S3 is null) return null;
        if (!CanChangeStorage) return BusyText;
        var source = SnapshotSource;
        CancelSetup(BackupDestination.S3);
        UpdateConfig(config => config.RemovingS3Storage());
        DeleteS3Secret();
        TurnedOff(source);
        return null;
    }

    public string? StopBackingUpToFuto()
    {
        if (!IsOn(BackupDestination.Futo)) return null;
        if (!CanChangeStorage) return BusyText;
        var source = SnapshotSource;
        CancelSetup(BackupDestination.Futo);
        UpdateConfig(config => config.StoppingFuto());
        WaitingForWriteOnceOff = false;
        TurnedOff(source);
        return null;
    }

    public string? BackUpToFuto()
    {
        if (!HasSession || IsOn(BackupDestination.Futo)) return null;
        if (!CanChangeStorage) return BusyText;
        SetupDestination = BackupDestination.Futo;
        UpdateConfig(config => config.ResumingFuto());
        RefreshSignedIn();
        if (!IsOn(BackupDestination.Futo))
        {
            RetrySetup();
            return null;
        }

        BrowseDestination = BackupDestination.Futo;
        _ = RefreshSnapshotsAsync();
        return null;
    }

    public bool OffersOtherDestination => Config.OffersOtherDestination == true && SignedIn && Destinations.Count == 1 && !NeedsOnboarding;

    public BackupDestination OtherDestination => Destinations is [BackupDestination.Futo] ? BackupDestination.S3 : BackupDestination.Futo;

    public void DismissOtherDestinationOffer()
    {
        if (Config.OffersOtherDestination is null) return;
        UpdateConfig(config => config with { OffersOtherDestination = null });
        OnPropertyChanged(nameof(OffersOtherDestination));
    }

    public void CancelSettingUpAnother()
    {
        if (!IsSettingUpAnother) return;
        var destination = SetupDestination;
        CancelSetup(destination);
        if (destination == BackupDestination.S3)
        {
            UpdateConfig(config => config.RemovingS3Storage());
            DeleteS3Secret();
        }

        SetupDestination = Destinations[0];
    }

    public void RetrySetup()
    {
        if (!HasStorageAccess) return;
        CancelLogin();
        ContinueSetup();
    }

    private void TurnedOff(BackupDestination previousSource)
    {
        sessionGeneration++;
        RefreshSignedIn();
        ThisRepository = null;
        OtherDevices = [];
        RepositorySize = null;
        RepositorySizeEstimated = false;
        MissingOnService = false;
        if (Enum.GetValues<BackupDestination>().All(destination => Config.FailureNotifiedAtFor(destination) is null))
        {
            platform.WithdrawFailureNotifications();
        }

        ShowSnapshotSourceChange(previousSource);
        RecomputeNextRun();
        _ = RefreshStorageAsync();
    }

    private void CancelSetup(BackupDestination destination)
    {
        if (SetupDestination != destination) return;
        loginGeneration++;
        onboardingGeneration++;
        login?.Cancel();
        login = null;
        unlocks?.Cancel();
        unlocks = null;
        Login = new LoginState.Idle();
        if (SignedIn)
        {
            RecoveryKeyStep = null;
            HoldRecoveryKey(null);
        }
    }

    private void DeleteS3Secret()
    {
        try
        {
            account.Secrets.Delete(SecretKey.S3SecretAccessKey);
        }
        catch (Exception)
        {
        }
    }

    private string? StoredS3Secret()
    {
        try
        {
            return account.Secrets.Get(SecretKey.S3SecretAccessKey);
        }
        catch (Exception)
        {
            return null;
        }
    }
}
