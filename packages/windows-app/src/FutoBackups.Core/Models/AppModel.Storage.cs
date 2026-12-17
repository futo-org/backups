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

        SwitchStorage(config => config.UsingS3Storage(storage));
        return null;
    }

    public string? UseFutoStorage()
    {
        if (!Config.UsesS3) return null;
        if (!CanChangeStorage) return BusyText;
        SwitchStorage(config => config.UsingFutoStorage());
        return null;
    }

    public void RetrySetup()
    {
        if (!HasStorageAccess) return;
        CancelLogin();
        ContinueSetup();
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

    private void SwitchStorage(Func<AppConfig, AppConfig> change)
    {
        var previousDestination = Config.DestinationKey;
        UpdateConfig(change);
        var changesRepository = Config.DestinationKey != previousDestination;
        if (changesRepository)
        {
            sessionGeneration++;
            onboardingGeneration++;
            unlocks?.Cancel();
            unlocks = null;
            platform.WithdrawFailureNotifications();
            Snapshots = [];
            SnapshotsLoad = SnapshotsLoad.NotLoaded;
            SnapshotsError = null;
            LastError = null;
            RestoredFolders = [];
            ThisRepository = null;
            OtherDevices = [];
            MissingOnService = false;
            RepositorySize = null;
            RepositorySizeEstimated = false;
            WaitingForWriteOnceOff = false;
            RecoveryKeyStep = null;
            HoldRecoveryKey(null);
            SignedIn = HasStorageAccess && Config.RepositoryId is not null && Config.RecoveryKeyConfirmedAt is not null;
            RecomputeNextRun();
        }

        if (SignedIn)
        {
            if (changesRepository)
            {
                _ = RefreshSnapshotsAsync();
            }
        }
        else if (HasStorageAccess)
        {
            RetrySetup();
        }
    }
}
