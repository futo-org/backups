using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Models;

public sealed partial class AppModel
{
    public bool HasSavedS3Secret => StoredS3Secret() is not null;

    public bool CanChangeStorage => !changingStorage && StorageIdle;

    private bool StorageIdle => Activity is null && operationTask is null && !IsResetting && !BackupDeletion.IsRunning && !shuttingDown;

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
            return ErrorMessage.S3CheckText(error, storage.HostDisplayName);
        }
    }

    public async Task<string?> UseS3StorageAsync(S3StorageDraft draft)
    {
        if (!CanChangeStorage) return BusyText;
        S3Storage storage;
        try
        {
            storage = draft.Storage();
        }
        catch (S3SettingsException error)
        {
            return error.Message;
        }

        BackupDestination source;
        ReserveStorageChange(true);
        try
        {
            string? previousSecret = null;
            try
            {
                await ChangeSecretsAsync(() => Task.Run(() =>
                {
                    previousSecret = StoredS3Secret();
                    account.Secrets.Set(SecretKey.S3SecretAccessKey, draft.Secret(previousSecret));
                }));
            }
            catch (S3SettingsException error)
            {
                return error.Message;
            }
            catch (Exception error)
            {
                return account.Secrets.FailureMessage(error);
            }

            if (!StorageIdle)
            {
                await RestoreS3SecretAsync(previousSecret);
                return BusyText;
            }

            source = SnapshotSource;
            var previousRepository = Config.S3Repository?.RepositoryId;
            var moves = Config.S3?.DestinationKey != storage.DestinationKey;
            var interruptsSetup = moves && Config.S3 is not null && SetupDestination == BackupDestination.S3;
            if (interruptsSetup)
            {
                CancelSetup(BackupDestination.S3);
            }

            if (await UpdateConfigOnDiskAsync(config => config.UsingS3Storage(storage)) is { } notSaved)
            {
                await RestoreS3SecretAsync(previousSecret);
                if (interruptsSetup && !IsOn(BackupDestination.S3))
                {
                    RetrySetup();
                }

                return notSaved;
            }

            if (moves)
            {
                sessionGeneration++;
            }

            if (Config.S3Repository?.RepositoryId != previousRepository && SnapshotSource == BackupDestination.S3)
            {
                Snapshots = [];
                SnapshotsLoad = SnapshotsLoad.NotLoaded;
            }
        }
        finally
        {
            ReserveStorageChange(false);
        }

        RefreshSignedIn();
        if (!IsOn(BackupDestination.S3))
        {
            SetupDestination = BackupDestination.S3;
            RetrySetup();
            return null;
        }

        ShowSnapshotSourceChange(source);
        if (SnapshotSource == BackupDestination.S3)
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

    public bool CanChooseAnotherStorage => !SignedIn && SetupDestination == BackupDestination.S3 && Config.S3 is not null && Config.S3Repository?.RepositoryId is null && Login is LoginState.Failed;

    public void ChooseAnotherStorage()
    {
        if (!CanChooseAnotherStorage) return;
        CancelSetup(BackupDestination.S3);
        UpdateConfig(config => config.RemovingS3Storage());
        DeleteS3Secret();
        HoldRecoveryKey(null);
        RecoveryKeyStep = null;
        Login = new LoginState.Idle();
        SetupDestination = BackupDestination.Futo;
        RefreshSignedIn();
    }

    public void CancelEarlierKey()
    {
        if (RecoveryKeyStep is not RecoveryKeyStep.ImportKey { EarlierKeyOf: { } destination }) return;
        onboardingGeneration++;
        RecoveryKeyStep = null;
        var source = SnapshotSource;
        if (destination == BackupDestination.S3)
        {
            UpdateConfig(config => config.RemovingS3Storage());
            DeleteS3Secret();
        }
        else
        {
            UpdateConfig(config => config.StoppingFuto());
        }

        if (HasDestinations)
        {
            SetupDestination = Destinations[0];
        }

        TurnedOff(source);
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
        var running = login;
        login = null;
        unlocks?.Cancel();
        unlocks = null;
        Login = new LoginState.Idle();
        running?.Cancel();
        if (SignedIn)
        {
            RecoveryKeyStep = null;
            HoldRecoveryKey(null);
        }
    }

    private void ReserveStorageChange(bool reserved)
    {
        changingStorage = reserved;
        OnPropertyChanged(nameof(CanChangeStorage));
        SettleBusyRefusal();
        NotifyOperationChanged();
    }

    private Task RestoreS3SecretAsync(string? previousSecret) => ChangeSecretsAsync(() => Task.Run(() =>
    {
        try
        {
            if (previousSecret is null)
            {
                account.Secrets.Delete(SecretKey.S3SecretAccessKey);
            }
            else
            {
                account.Secrets.Set(SecretKey.S3SecretAccessKey, previousSecret);
            }
        }
        catch (Exception)
        {
        }
    }));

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
