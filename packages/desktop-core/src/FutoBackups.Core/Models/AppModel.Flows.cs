using System.Globalization;

using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Models;

public sealed partial class AppModel
{
    private static string SetupIncomplete => Text.ErrorSetupIncomplete;
    private static string OwnerUnavailableMessage => Text.ErrorOwnerUnavailable;

    private CancellationTokenSource? login;
    private int loginGeneration;
    private int onboardingGeneration;
    private string? pendingRecoveryKey;
    private bool pendingRecoveryKeyConfirmed;
    private CancellationTokenSource? storedKeyChecks;
    private Task? storedKeyCheckTask;
    private Task storedKeyChecksSettled = Task.CompletedTask;
    private CancellationTokenSource? backupDeletion;
    private CancellationTokenSource? unlocks;
    private readonly Dictionary<BackupDestination, EngineActivity> destinationActivities = [];

    public BackupDestination DeletionTarget { get; private set; }

    public bool IsSettingUpAnother => SignedIn && !IsOn(SetupDestination);
    private Task unlocksSettled = Task.CompletedTask;
    private CancellationTokenSource? startupRotation;
    private Task startupRotationSettled = Task.CompletedTask;
    private Task secretWrites = Task.CompletedTask;
    private Task localReset = Task.CompletedTask;
    private SupportLog? retryLog;
    private BackupRun? retryRun;

    private enum UnlockKind
    {
        Finished,
        Failed,
        Superseded,
    }

    private sealed record UnlockAttempt(UnlockKind Kind, ExistingBackupUnlock Unlock = ExistingBackupUnlock.WrongKey, string? Message = null);

    public async Task StartLoginAsync()
    {
        if (login is not null) return;
        if (engine is null)
        {
            Login = new LoginState.Failed(missingHelperText ?? SetupIncomplete);
            return;
        }

        if (SetupDestination == BackupDestination.Futo && HasSession && Login is LoginState.Failed && (!SignedIn || IsSettingUpAnother))
        {
            ContinueSetup();
            return;
        }

        if (HasSession && !IsOn(BackupDestination.Futo) && Login is not LoginState.Failed)
        {
            LastError = BackUpToFuto();
            return;
        }

        SetupDestination = BackupDestination.Futo;
        var generation = ++loginGeneration;
        var cancellation = login = new CancellationTokenSource();
        try
        {
            var server = Config.ServerUrl;
            var authorization = await account.StartDeviceAuthorizationAsync(server, cancellation.Token);
            if (generation != loginGeneration) return;
            var url = new Uri(authorization.VerificationUriComplete ?? authorization.VerificationUri);
            Login = new LoginState.Waiting(authorization.UserCode, url);
            await platform.OpenAsync(url);
            var token = await account.WaitForTokenAsync(server, authorization, Config.Host, cancellation.Token);
            if (generation != loginGeneration) return;
            await secretWrites;
            if (generation != loginGeneration) return;
            IAccountApi? client = null;
            AuthInfo? verified = null;
            if (Config.AccountId is { } owner)
            {
                client = await account.ClientAsync(server, token, cancellation.Token);
                verified = await client.MeAsync(cancellation.Token);
                if (generation != loginGeneration) return;
                if (verified.Id != owner)
                {
                    RefuseOtherAccount(client);
                    return;
                }
            }

            var serverSaved = await SaveServerAsync(server);
            if (generation != loginGeneration) return;
            if (!serverSaved)
            {
                login = null;
                Login = new LoginState.Failed(string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotSaveSettings, Text.ErrorSignInRequiresSavedServer));
                RevokeToken(server, token);
                return;
            }

            await StoreTokenAsync(token, generation, cancellation.Token);
            if (generation != loginGeneration) return;
            sessionToken = token;
            HasSession = true;
            SessionExpired = false;
            LastError = null;
            ResetAnnouncements();
            Login = new LoginState.Finishing();
            client ??= await account.ClientAsync(server, token, cancellation.Token);
            var signedIn = verified ?? await client.MeAsync(cancellation.Token);
            if (generation != loginGeneration) return;
            Account = signedIn;
            UpdateConfig(config => config.ResumingFuto());
            if (Config.RepositoryId is { } repositoryId)
            {
                var repositories = await client.ListRepositoriesAsync(cancellation.Token);
                if (generation != loginGeneration) return;
                var current = repositories.FirstOrDefault(repository => repository.Id == repositoryId);
                MissingOnService = current is null;
                if (current is not null)
                {
                    RememberAccountOwningBackup(signedIn);
                    if (current.Worm != Config.IsWriteOnce)
                    {
                        UpdateConfig(config => config with { WriteOnce = current.Worm });
                    }
                }
            }

            Report("Connected FUTO Backups backend", new() { ["backendId"] = Telemetry.FutoCloudBackendId });
            if (missingHelperText is not null)
            {
                Report("Bootstrap error", new() { ["error"] = missingHelperText }, force: true);
            }

            login = null;
            Login = new LoginState.Idle();
            var wasSignedIn = SignedIn;
            if (wasSignedIn)
            {
                RefreshSignedIn();
            }

            if (SignedIn && IsOn(BackupDestination.Futo))
            {
                if (!MissingOnService && (!wasSignedIn || SnapshotSource == BackupDestination.Futo))
                {
                    await RefreshSnapshotsAsync();
                }

                return;
            }

            ContinueSetup();
        }
        catch (Exception error)
        {
            if (generation != loginGeneration) return;
            login = null;
            var text = Message(error);
            Login = text is null ? new LoginState.Idle() : new LoginState.Failed(text);
            if (SignedIn && text is not null)
            {
                LastError = text;
            }
        }
    }

    private void RefuseOtherAccount(IAccountApi otherSession)
    {
        login = null;
        Login = new LoginState.Failed(Text.ErrorWrongAccount);
        if (SignedIn)
        {
            LastError = Text.ErrorWrongAccount;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                await otherSession.LogoutAsync();
            }
            catch (Exception)
            {
            }
        });
    }

    private void RememberAccountOwningBackup(AuthInfo owner)
    {
        if (Config.AccountId is null)
        {
            UpdateConfig(config => config with { AccountId = owner.Id });
        }
    }

    private async Task LearnAccountOwningBackupAsync(IAccountApi listedBy, string listedWith, string repositoryId)
    {
        try
        {
            var owner = await listedBy.MeAsync();
            if (sessionToken == listedWith && Config.RepositoryId == repositoryId)
            {
                RememberAccountOwningBackup(owner);
            }
        }
        catch (Exception)
        {
        }
    }

    public void CancelLogin()
    {
        if (login is not { } running) return;
        loginGeneration++;
        login = null;
        Login = new LoginState.Idle();
        running.Cancel();
    }

    public void DismissRecoveryKeyEntry()
    {
        if (RecoveryKeyStep is RecoveryKeyStep.ImportKey { EarlierKeyOf: not null })
        {
            CancelEarlierKey();
        }
        else if (SignedIn && RecoveryKeyStep is RecoveryKeyStep.ImportKey)
        {
            RecoveryKeyStep = null;
        }
    }

    public void ShowRecoveryKeyStep(RecoveryKeyStep step)
    {
        if (step is RecoveryKeyStep.ImportKey && !IsRecoveringLostKey) return;
        onboardingGeneration++;
        switch (step)
        {
            case RecoveryKeyStep.ChooseRepository choose:
                StartStoredKeyChecks(choose.Repositories);
                break;
            case RecoveryKeyStep.Save or RecoveryKeyStep.Confirm or RecoveryKeyStep.ImportKey:
                HoldRecoveryKey(null);
                break;
        }

        RecoveryKeyStep = step;
    }

    public async Task<string?> ShowExistingBackupsAsync()
    {
        var generation = ++onboardingGeneration;
        if (!CanImportRecoveryKey) return Text.ErrorAlreadyHasRecoveryKey;
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        try
        {
            var repositories = await engine.RepositoriesOfThisTypeAsync(Config.For(SetupDestination));
            var storedKey = HasMasterKey ? engine.StoredMasterKey() : null;
            if (generation != onboardingGeneration || !HasStorageAccess) return null;
            if (repositories.Count == 0)
            {
                HoldRecoveryKey(null);
                ShowRecoveryKeyStep(new RecoveryKeyStep.NewBackupKey([]));
                return null;
            }

            HoldRecoveryKey(storedKey);
            ShowRecoveryKeyStep(new RecoveryKeyStep.ChooseRepository(repositories));
            return null;
        }
        catch (Exception error)
        {
            if (generation != onboardingGeneration || !HasStorageAccess) return null;
            return Message(error, SetupDestination);
        }
    }

    public string? RecoveryKey() => ReadRecoveryKey().Key;

    public RecoveryKeyRead ReadRecoveryKey() => ReadRecoveryKey(Config.HasAnyRepository);

    public Task<RecoveryKeyRead> ReadRecoveryKeyAsync() => Config.HasAnyRepository
        ? Task.Run(() => ReadRecoveryKey(storedOnly: true))
        : ChangeSecretsAsync(() => Task.Run(() => ReadRecoveryKey(storedOnly: false)));

    private RecoveryKeyRead ReadRecoveryKey(bool storedOnly)
    {
        if (engine is null) return new(null, null);
        try
        {
            return new(storedOnly ? engine.StoredMasterKey() : engine.MasterKey(), null);
        }
        catch (Exception error)
        {
            return new(null, account.Secrets.FailureMessage(error));
        }
    }

    public async Task<string?> RevealRecoveryKeyAsync(Func<bool>? beginRead = null, Action<string>? reveal = null)
    {
        var generation = sessionGeneration;
        var token = sessionToken;
        var hadSession = HasSession;
        var repository = Config.RepositoryId;
        bool SameSession() => generation == sessionGeneration && token == sessionToken && hadSession == HasSession && !IsResetting && repository == Config.RepositoryId;

        var check = await platform.ConfirmOwnerAsync(Text.KeyWantsToShow);
        if (!SameSession()) return null;
        if (check == OwnerCheck.Unavailable)
        {
            LastError = OwnerUnavailableMessage;
        }

        if (check != OwnerCheck.Confirmed || beginRead?.Invoke() == false) return null;
        var (key, _) = await ReadRecoveryKeyAsync();
        if (key is null || !SameSession()) return null;
        reveal?.Invoke(key);
        return key;
    }

    public bool ConfirmRecoveryKey(string input)
    {
        onboardingGeneration++;
        return ConfirmRecoveryKey(input, RecoveryKey());
    }

    public async Task<bool> ConfirmRecoveryKeyAsync(string input)
    {
        var generation = ++onboardingGeneration;
        var step = RecoveryKeyStep;
        var (key, _) = await ReadRecoveryKeyAsync();
        return generation == onboardingGeneration && ReferenceEquals(step, RecoveryKeyStep) && ConfirmRecoveryKey(input, key);
    }

    private bool ConfirmRecoveryKey(string input, string? key)
    {
        if (!HasStorageAccess || key is null || !RepositoryKeys.Matches(input, key)) return false;
        HasMasterKey = true;
        MarkRecoveryKeyConfirmed();
        return true;
    }

    public async Task<string?> ImportRecoveryKeyAsync(string input)
    {
        var destination = (HasSession && Config.RepositoryId is not null) || Config.RepositoryFor(BackupDestination.S3) is null ? BackupDestination.Futo : BackupDestination.S3;
        if (!IsRecoveringLostKey || Config.RepositoryFor(destination) is not { } repositoryId) return Text.ErrorAlreadyHasRecoveryKey;
        if (RepositoryKeys.NormalizedMasterKey(input) is not { } normalized) return Text.ErrorInvalidRecoveryKey;
        var attempt = await UnlockRepositoryAsync(destination, repositoryId, normalized, false);
        switch (attempt.Kind)
        {
            case UnlockKind.Superseded:
                return null;
            case UnlockKind.Failed:
                return attempt.Message;
            case UnlockKind.Finished when attempt.Unlock == ExistingBackupUnlock.Unlocked:
                HasMasterKey = true;
                if (SignedIn)
                {
                    LastError = null;
                    RecoveryKeyStep = null;
                    await RefreshSnapshotsAsync();
                }
                else
                {
                    MarkRecoveryKeyConfirmed();
                }

                return null;
            default:
                return Text.ErrorKeyDoesNotOpenBackup;
        }
    }

    public async Task<string?> ChooseRepositoryAsync(RemoteRepository repository, IReadOnlyList<RemoteRepository> among)
    {
        if (pendingRecoveryKey is not { } storedKey)
        {
            ShowRecoveryKeyStep(new RecoveryKeyStep.RepositoryKey(repository, among, false));
            return null;
        }

        var attempt = await UnlockRepositoryAsync(SetupDestination, repository.Id, storedKey, true);
        switch (attempt.Kind)
        {
            case UnlockKind.Superseded:
                return null;
            case UnlockKind.Failed:
                StartStoredKeyChecks(among);
                return attempt.Message;
            case UnlockKind.Finished when attempt.Unlock == ExistingBackupUnlock.Unlocked:
                await ContinueRepositoryAsync(repository);
                return null;
            default:
                ShowRecoveryKeyStep(new RecoveryKeyStep.RepositoryKey(repository, among, true));
                return null;
        }
    }

    public async Task<string?> EnterRepositoryKeyAsync(string input, RemoteRepository repository)
    {
        if (RepositoryKeys.NormalizedMasterKey(input) is not { } normalized) return Text.ErrorInvalidRecoveryKey;
        if (UsesOtherKeyThanRetainedBackups(normalized)) return Text.ErrorBackupUsesOtherKey;
        EnteredKeyChecks = new Dictionary<string, StoredKeyCheck>();
        var attempt = await UnlockRepositoryAsync(SetupDestination, repository.Id, normalized, false);
        switch (attempt.Kind)
        {
            case UnlockKind.Superseded:
                return null;
            case UnlockKind.Failed:
                SetEnteredKeyCheck(repository.Id, StoredKeyCheck.Unknown);
                return attempt.Message;
            case UnlockKind.Finished when attempt.Unlock == ExistingBackupUnlock.Unlocked:
                await ContinueRepositoryAsync(repository);
                return null;
            default:
                SetEnteredKeyCheck(repository.Id, StoredKeyCheck.DoesNotOpen);
                if (RecoveryKeyStep is RecoveryKeyStep.RepositoryKey step)
                {
                    StartKeyChecks(normalized, step.Among.Where(other => other.Id != repository.Id).Select(other => other.Id).ToList(), SetEnteredKeyCheck);
                }

                return string.Format(CultureInfo.CurrentCulture, Text.ErrorKeyDoesNotOpenRepository, repository.Name);
        }
    }

    public async Task<string?> StartNewBackupAsync(IReadOnlyList<RemoteRepository> insteadOf)
    {
        var generation = ++onboardingGeneration;
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        if (pendingRecoveryKey is not { } key || !pendingRecoveryKeyConfirmed)
        {
            ShowRecoveryKeyStep(new RecoveryKeyStep.NewBackupKey(insteadOf));
            return null;
        }

        return await ImportKeyAndStartAsync(key, generation);
    }

    public async Task<string?> StartNewBackupWithKeyAsync(string input)
    {
        var generation = ++onboardingGeneration;
        if (Config.RepositoryFor(SetupDestination) is not null) return Text.ErrorAlreadyHasBackup;
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        if (RepositoryKeys.NormalizedMasterKey(input) is { } entered && UsesOtherKeyThanRetainedBackups(entered)) return Text.ErrorBackupUsesOtherKey;
        return await ImportKeyAndStartAsync(input, generation);
    }

    private bool UsesOtherKeyThanRetainedBackups(string key) =>
        Config.RetainsBackupOnCurrentKeyBesides(SetupDestination) && engine?.StoredMasterKey() is { } inUse && inUse != key;

    private async Task<string?> ImportKeyAndStartAsync(string key, int generation)
    {
        await StopStoredKeyChecksAsync();
        if (generation != onboardingGeneration || !HasStorageAccess) return null;
        await StopUnlocksAsync();
        if (generation != onboardingGeneration || !HasStorageAccess) return null;
        try
        {
            if (!await ImportWhileCurrentAsync(key, generation, SetupDestination)) return null;
        }
        catch (Exception error)
        {
            return Message(error, SetupDestination);
        }

        HasMasterKey = true;
        HoldRecoveryKey(null);
        MarkRecoveryKeyConfirmed(false);
        return null;
    }

    private Task<bool> ImportWhileCurrentAsync(string key, int generation, BackupDestination destination) => ChangeSecretsAsync(async () =>
    {
        if (generation != onboardingGeneration || !HasAccess(destination)) return false;
        var replaced = await Task.Run(() => ReplaceMasterKey(key));
        if (generation == onboardingGeneration && HasAccess(destination)) return true;
        await Task.Run(() => PutBackMasterKey(replaced));
        return false;
    });

    private string? ReplaceMasterKey(string key)
    {
        var replaced = engine!.StoredMasterKey();
        engine.ImportMasterKey(key);
        return replaced;
    }

    private void PutBackMasterKey(string? replaced)
    {
        if (replaced is null)
        {
            account.Secrets.Delete(SecretKey.MasterKey);
        }
        else
        {
            engine!.ImportMasterKey(replaced);
        }
    }

    private async Task<UnlockAttempt> UnlockRepositoryAsync(BackupDestination destination, string repositoryId, string key, bool isStored)
    {
        var generation = ++onboardingGeneration;
        if (engine is null) return new UnlockAttempt(UnlockKind.Failed, Message: missingHelperText ?? SetupIncomplete);
        await StopStoredKeyChecksAsync();
        if (generation != onboardingGeneration || !HasAccess(destination)) return new UnlockAttempt(UnlockKind.Superseded);
        var reported = destination == BackupDestination.Futo;
        if (reported)
        {
            Report("Running repository import", new() { ["repositoryId"] = repositoryId });
        }

        try
        {
            var cancellation = unlocks ??= new CancellationTokenSource();
            var unlocking = engine.UnlockExistingRepositoryAsync(repositoryId, key, isStored, Config.For(destination), cancellation.Token);
            unlocksSettled = Task.WhenAll(unlocksSettled, unlocking);
            var unlock = await unlocking;
            if (generation != onboardingGeneration || !HasAccess(destination)) return new UnlockAttempt(UnlockKind.Superseded);
            if (unlock == ExistingBackupUnlock.Unlocked && !await ImportWhileCurrentAsync(key, generation, destination))
            {
                return new UnlockAttempt(UnlockKind.Superseded);
            }

            if (isStored)
            {
                SetStoredKeyCheck(repositoryId, unlock == ExistingBackupUnlock.Unlocked ? StoredKeyCheck.Opens : StoredKeyCheck.DoesNotOpen);
            }

            if (reported)
            {
                Report("Finished repository import", unlock == ExistingBackupUnlock.Unlocked
                    ? new() { ["repositoryId"] = repositoryId }
                    : new() { ["repositoryId"] = repositoryId, ["error"] = "wrong recovery key" });
            }

            return new UnlockAttempt(UnlockKind.Finished, unlock);
        }
        catch (Exception error)
        {
            if (generation != onboardingGeneration || !HasAccess(destination)) return new UnlockAttempt(UnlockKind.Superseded);
            if (reported)
            {
                Report("Finished repository import", new() { ["repositoryId"] = repositoryId, ["error"] = error });
            }

            return Message(error, destination) is { } text ? new UnlockAttempt(UnlockKind.Failed, Message: text) : new UnlockAttempt(UnlockKind.Superseded);
        }
    }

    private async Task ContinueRepositoryAsync(RemoteRepository repository)
    {
        HasMasterKey = true;
        HoldRecoveryKey(null);
        var destination = SetupDestination;
        UpdateConfig(config => config.WithRepository(destination, repository.Id) with
        {
            AccountId = destination == BackupDestination.Futo ? Account?.Id ?? config.AccountId : config.AccountId,
            RecoveryKeyConfirmedAt = DateTimeOffset.Now,
            WriteOnce = destination == BackupDestination.Futo ? repository.Worm : config.WriteOnce,
        });
        RecoveryKeyStep = null;
        RefreshSignedIn();
        BrowseDestination = destination;
        RecomputeNextRun();
        await RefreshSnapshotsAsync();
        if (Config.Folders.Count == 0 && Snapshots.MaxBy(snapshot => snapshot.Time) is { } latest)
        {
            var previous = latest.Paths.Where(path => Directory.Exists(path) || File.Exists(path)).ToList();
            if (previous.Count > 0)
            {
                UpdateConfig(config => config.CompletingOnboarding(previous, DateTimeOffset.Now, Style));
                ReportRepositoryChange();
            }
        }
    }

    private void HoldRecoveryKey(string? key, bool confirmed = false)
    {
        pendingRecoveryKeyConfirmed = key is not null && confirmed;
        if (key is not null && key == pendingRecoveryKey) return;
        storedKeyChecks?.Cancel();
        storedKeyChecks = null;
        storedKeyCheckTask = null;
        StoredKeyChecks = new Dictionary<string, StoredKeyCheck>();
        pendingRecoveryKey = key;
    }

    private void SetStoredKeyCheck(string repositoryId, StoredKeyCheck check) =>
        StoredKeyChecks = new Dictionary<string, StoredKeyCheck>(StoredKeyChecks) { [repositoryId] = check };

    private void SetEnteredKeyCheck(string repositoryId, StoredKeyCheck check) =>
        EnteredKeyChecks = new Dictionary<string, StoredKeyCheck>(EnteredKeyChecks) { [repositoryId] = check };

    private void StartStoredKeyChecks(IReadOnlyList<RemoteRepository> repositories)
    {
        if (pendingRecoveryKey is not { } storedKey || storedKeyCheckTask is not null) return;
        var unchecked_ = repositories.Select(repository => repository.Id)
            .Where(id => !StoredKeyChecks.TryGetValue(id, out var check) || check == StoredKeyCheck.Unknown).ToList();
        StartKeyChecks(storedKey, unchecked_, SetStoredKeyCheck);
    }

    private void StartKeyChecks(string key, IReadOnlyList<string> repositoryIds, Action<string, StoredKeyCheck> record)
    {
        if (engine is null || repositoryIds.Count == 0) return;
        storedKeyChecks?.Cancel();
        var previous = storedKeyChecksSettled;
        var cancellation = storedKeyChecks = new CancellationTokenSource();
        storedKeyChecksSettled = storedKeyCheckTask = Task.Run(async () =>
        {
            await previous;
            try
            {
                await engine.CheckKeyAsync(key, repositoryIds, Config.For(SetupDestination), (id, check) => platform.Post(() =>
                {
                    if (!cancellation.IsCancellationRequested)
                    {
                        record(id, check);
                    }
                }), cancellation.Token);
            }
            catch (Exception)
            {
            }

            platform.Post(() =>
            {
                if (storedKeyChecks == cancellation)
                {
                    storedKeyChecks = null;
                    storedKeyCheckTask = null;
                }
            });
        });
    }

    private async Task<bool> SaveServerAsync(Uri server)
    {
        if (savedServerUrl != server) SaveConfig();
        await FlushConfigAsync();
        return savedServerUrl == server;
    }

    private Task StoreTokenAsync(string token, int generation, CancellationToken cancellation) => ChangeSecretsAsync(async () =>
    {
        try
        {
            cancellation.ThrowIfCancellationRequested();
            await account.Secrets.SetAsync(SecretKey.AccessToken, token, cancellation);
        }
        finally
        {
            if (generation != loginGeneration)
            {
                await ForgetAbandonedTokenAsync(token);
            }
        }
    });

    private Task ChangeSecretsAsync(Func<Task> change) => ChangeSecretsAsync(async () =>
    {
        await change();
        return true;
    });

    private async Task<T> ChangeSecretsAsync<T>(Func<Task<T>> change)
    {
        var previous = secretWrites;
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        secretWrites = changed.Task;
        try
        {
            await previous;
            return await change();
        }
        finally
        {
            changed.TrySetResult();
        }
    }

    private Task ForgetSignInAsync() => ChangeSecretsAsync(async () =>
    {
        try
        {
            await account.Secrets.DeleteAsync(SecretKey.AccessToken);
        }
        catch (Exception)
        {
            LastError = Text.ErrorCouldNotRemoveSignIn;
        }
    });

    private async Task ForgetAbandonedTokenAsync(string token)
    {
        try
        {
            await Task.Run(() =>
            {
                if (account.Secrets.Get(SecretKey.AccessToken) == token)
                {
                    account.Secrets.Delete(SecretKey.AccessToken);
                }
            });
        }
        catch (Exception)
        {
            if (login is null && Login is LoginState.Idle)
            {
                Login = new LoginState.Failed(Text.ErrorCouldNotRemoveSignIn);
            }
        }
    }

    private async Task StopUnlocksAsync()
    {
        unlocks?.Cancel();
        unlocks = null;
        try
        {
            await unlocksSettled;
        }
        catch (Exception)
        {
        }
    }

    private async Task StopStoredKeyChecksAsync()
    {
        storedKeyChecks?.Cancel();
        storedKeyChecks = null;
        storedKeyCheckTask = null;
        await storedKeyChecksSettled;
        StoredKeyChecks = StoredKeyChecks.Where(pair => pair.Value != StoredKeyCheck.Checking).ToDictionary();
        EnteredKeyChecks = EnteredKeyChecks.Where(pair => pair.Value != StoredKeyCheck.Checking).ToDictionary();
    }

    private void MarkRecoveryKeyConfirmed(bool offeringExistingRepositories = true)
    {
        UpdateConfig(config => config with { RecoveryKeyConfirmedAt = DateTimeOffset.Now });
        ContinueSetup(offeringExistingRepositories);
    }

    public void ContinueSetup(bool offeringExistingRepositories = true)
    {
        if (IsRecoveringLostKey)
        {
            RecoveryKeyStep = new RecoveryKeyStep.ImportKey();
            return;
        }

        if (!Config.HasAnyRepository && !HasMasterKey)
        {
            UpdateConfig(config => config with { RecoveryKeyConfirmedAt = null });
            RecoveryKeyStep = new RecoveryKeyStep.Save();
            return;
        }

        if (Config.RecoveryKeyConfirmedAt is null)
        {
            RecoveryKeyStep = new RecoveryKeyStep.Save();
            return;
        }

        if (Config.RepositoryFor(SetupDestination) is not null && Config.EarlierKeyFor(SetupDestination) is { } earlierKey)
        {
            Login = new LoginState.Idle();
            RecoveryKeyStep = new RecoveryKeyStep.ImportKey(SetupDestination);
            _ = ResumeIfKeyUnchangedAsync(SetupDestination, earlierKey);
            return;
        }

        RecoveryKeyStep = null;
        if (engine is null)
        {
            Login = new LoginState.Failed(missingHelperText ?? SetupIncomplete);
            return;
        }

        Login = new LoginState.Finishing();
        _ = SetUpRepositoryAsync(offeringExistingRepositories, loginGeneration);
    }

    private async Task ResumeIfKeyUnchangedAsync(BackupDestination destination, string earlierKey)
    {
        var generation = onboardingGeneration;
        var (current, _) = await Task.Run(() => ReadRecoveryKey(storedOnly: true));
        if (generation != onboardingGeneration || current is null || Config.EarlierKeyFor(destination) != earlierKey || RepositoryKeys.Fingerprint(current) != earlierKey) return;
        await ResumeWithCurrentKeyAsync(destination);
    }

    public async Task<string?> EnterEarlierKeyAsync(string input)
    {
        if (RecoveryKeyStep is not RecoveryKeyStep.ImportKey { EarlierKeyOf: { } destination }) return null;
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        if (RepositoryKeys.NormalizedMasterKey(input) is not { } normalized) return Text.ErrorInvalidRecoveryKey;
        if (OperationRunning) return BusyText;
        var generation = ++onboardingGeneration;
        var view = Config.For(destination);
        var cancellation = operation = new CancellationTokenSource();
        Activity = ActivityPhase.ChangingRecoveryKey;
        var adoption = Task.Run(() => engine.AdoptCurrentKeyAsync(normalized, view, cancellation.Token));
        operationTask = adoption;
        NotifyOperationChanged();
        ExistingBackupUnlock unlock;
        try
        {
            unlock = await adoption;
        }
        catch (Exception error)
        {
            if (generation != onboardingGeneration) return null;
            return Message(error, destination) ?? Text.ErrorKeyChangeCancelled;
        }
        finally
        {
            if (operationTask == adoption)
            {
                FinishOperation();
            }
        }

        if (generation != onboardingGeneration || Config.RepositoryFor(destination) != view.RepositoryId) return null;
        if (unlock != ExistingBackupUnlock.Unlocked) return Text.ErrorKeyDoesNotOpenBackup;
        await ResumeWithCurrentKeyAsync(destination);
        return null;
    }

    private async Task ResumeWithCurrentKeyAsync(BackupDestination destination)
    {
        onboardingGeneration++;
        UpdateConfig(config => config.ClearingEarlierKey(destination));
        RecoveryKeyStep = null;
        Login = new LoginState.Idle();
        RefreshSignedIn();
        BrowseDestination = destination;
        RecomputeNextRun();
        _ = RefreshStorageAsync();
        await RefreshSnapshotsAsync();
    }

    private async Task SetUpRepositoryAsync(bool offeringExisting, int generation)
    {
        var cancellation = login = new CancellationTokenSource();
        var destination = SetupDestination;
        try
        {
            var setup = await engine!.SetUpRepositoryAsync(Config.For(destination), offeringExisting, cancellation.Token);
            if (generation != loginGeneration) return;
            login = null;
            Login = new LoginState.Idle();
            switch (setup)
            {
                case RepositorySetup.ChooseExisting existing:
                    HoldRecoveryKey(existing.MasterKey, true);
                    ShowRecoveryKeyStep(new RecoveryKeyStep.ChooseRepository(existing.Repositories));
                    break;
                case RepositorySetup.Ready ready:
                    UpdateConfig(config => destination == BackupDestination.S3 ? config.WithRepository(destination, ready.RepositoryId) : config with
                    {
                        RepositoryId = ready.RepositoryId,
                        AccountId = config.RepositoryId == ready.RepositoryId ? config.AccountId : Account?.Id ?? config.AccountId,
                        WriteOnce = config.RepositoryId == ready.RepositoryId ? config.WriteOnce : null,
                    });
                    RefreshSignedIn();
                    BrowseDestination = destination;
                    RecomputeNextRun();
                    await RefreshSnapshotsAsync();
                    break;
            }
        }
        catch (Exception error)
        {
            if (generation != loginGeneration) return;
            login = null;
            if (error is EngineException { Error: EngineError.MissingMasterKey })
            {
                HasMasterKey = false;
                UpdateConfig(config => config with { RecoveryKeyConfirmedAt = null });
                RecoveryKeyStep = new RecoveryKeyStep.Save();
                Login = new LoginState.Idle();
                return;
            }

            Login = Message(error, destination) is { } text ? new LoginState.Failed(text) : new LoginState.Idle();
        }
    }

    public void Logout()
    {
        if (Config.S3 is not null)
        {
            SignOutOfAccount();
            return;
        }

        var serverUrl = Config.ServerUrl;
        var token = sessionToken;
        sessionToken = null;
        sessionGeneration++;
        onboardingGeneration++;
        operation?.Cancel();
        _ = ForgetRetryAsync();
        unlocks?.Cancel();
        unlocks = null;
        Account = null;
        Snapshots = [];
        SnapshotsLoad = SnapshotsLoad.NotLoaded;
        SignedIn = false;
        HasSession = false;
        MissingOnService = false;
        SessionExpired = false;
        RestoredFolders = [];
        RecoveryKeyStep = null;
        HoldRecoveryKey(null);
        loginGeneration++;
        var running = login;
        login = null;
        Login = new LoginState.Idle();
        running?.Cancel();
        if (Config.ActiveRunStartedAt is not null)
        {
            UpdateConfig(config => config with { ActiveRunStartedAt = null });
        }

        ResetAnnouncements();
        if (token is null) return;
        _ = ForgetSignInAsync();
        RevokeToken(serverUrl, token);
    }

    private void RevokeToken(Uri server, string token) => _ = Task.Run(async () =>
    {
        try
        {
            var client = await account.ClientAsync(server, token);
            await client.LogoutAsync();
        }
        catch (Exception)
        {
        }
    });

    private void SignOutOfAccount()
    {
        var serverUrl = Config.ServerUrl;
        var token = sessionToken;
        var source = SnapshotSource;
        var primary = PrimaryDestination;
        sessionToken = null;
        futoSessionGeneration++;
        if (SetupDestination == BackupDestination.Futo)
        {
            loginGeneration++;
            onboardingGeneration++;
            var running = login;
            login = null;
            Login = new LoginState.Idle();
            running?.Cancel();
            RecoveryKeyStep = null;
            HoldRecoveryKey(null);
        }

        _ = AbandonRetryAsync();
        Account = null;
        HasSession = false;
        SessionExpired = false;
        MissingOnService = false;
        RefreshSignedIn();
        ShowSnapshotSourceChange(source);
        if (PrimaryDestination != primary)
        {
            ThisRepository = null;
            OtherDevices = [];
            RepositorySize = null;
            RepositorySizeEstimated = false;
            WaitingForWriteOnceOff = false;
            _ = RefreshStorageAsync();
        }

        ResetAnnouncements();
        if (token is null) return;
        _ = ForgetSignInAsync();
        RevokeToken(serverUrl, token);
    }

    public void FinishOnboarding(IReadOnlyList<string> folders, RetentionPreset retention, bool backUpNow)
    {
        UpdateConfig(config => config.CompletingOnboarding(folders, DateTimeOffset.Now, Style) with { Retention = config.IsWriteOnce ? SnapshotRetention.KeepAll : retention.Retention(), OffersOtherDestination = Destinations.Count == 1 ? true : null });
        RecomputeNextRun();
        ReportRepositoryChange();
        if (backUpNow)
        {
            BackUpNow();
        }
    }

    public void StartReplacementBackup()
    {
        if (!MissingOnService || engine is null || operationTask is not null) return;
        _ = ForgetRetryAsync();
        MissingOnService = false;
        SignedIn = false;
        Snapshots = [];
        UpdateConfig(config => config with { RepositoryId = null, LastRun = null, ScheduleAnchor = DateTimeOffset.Now, WriteOnce = null });
        SetupDestination = BackupDestination.Futo;
        RefreshSignedIn();
        Login = new LoginState.Finishing();
        _ = SetUpRepositoryAsync(false, loginGeneration);
    }

    public void BackUpNow(bool scheduled = false)
    {
        if (shuttingDown || Activity is not null || operationTask is not null || changingStorage || IsResetting || backupDeletion is not null) return;
        string? refusal = null;
        if (engine is null)
        {
            refusal = missingHelperText;
        }
        else if (!HasSession && Config.S3 is null)
        {
            refusal = Text.CommonNotSignedIn;
        }
        else if (!SignedIn)
        {
            refusal = Text.ErrorFinishSetupFirst;
        }
        else if (IsMissingRecoveryKey)
        {
            refusal = Message(new EngineException(EngineError.MissingMasterKey));
        }
        else if (!HasDestinations)
        {
            refusal = Text.ErrorNoRepositoryYet;
        }
        else if (Config.Folders.Count == 0)
        {
            refusal = Text.ErrorNoFoldersSelected;
        }

        if (refusal is not null || engine is null)
        {
            LastError = refusal;
            return;
        }

        if (!scheduled)
        {
            _ = ForgetRetryAsync();
        }

        var snapshot = Config;
        var generation = sessionGeneration;
        Activity = ActivityPhase.Preparing;
        LastError = null;
        UpdateConfig(config => config with { ActiveRunStartedAt = DateTimeOffset.Now });
        var destinations = Destinations;
        DestinationProgress = new Dictionary<BackupDestination, BackupProgress>();
        WaitingDestinations = [];
        destinationActivities.Clear();
        if (scheduled && destinations.Contains(BackupDestination.Futo))
        {
            Report("Running schedule for 1 repositories", new() { ["lastRun"] = DateTimeOffset.Now, ["repositories"] = new[] { snapshot.RepositoryId } });
        }

        StartOperation(cancellation => RunBackupAsync(engine, snapshot, destinations, generation, scheduled, cancellation));
    }

    private async Task RunBackupAsync(IBackupEngine engine, AppConfig snapshot, IReadOnlyList<BackupDestination> destinations, int generation, bool scheduled, CancellationToken cancellation)
    {
        var started = DateTimeOffset.Now;
        var pending = Retry;
        var supportLog = retryLog;
        Retry = null;
        retryLog = null;
        BackupRetry? retry = null;
        var keepsLog = false;
        var completed = false;
        var attempt = (pending?.Attempt ?? 0) + 1;
        try
        {
            BackupRun run;
            try
            {
                using var wakeLock = snapshot.KeepsAwake ? platform.KeepAwake() : null;
                if (supportLog is null)
                {
                    supportLog = await StartSupportLogAsync(snapshot, "backup", started, cancellation);
                    if (supportLog is not null)
                    {
                        UpdateConfig(config => config with { SupportModeRunsRemaining = config.SupportModeRunsRemaining is > 1 ? config.SupportModeRunsRemaining - 1 : null });
                    }
                }

                try
                {
                    await engine.FinishPendingKeyRotationAsync(snapshot, cancellation);
                }
                catch (Exception error) when (!ErrorMessage.IsCancellation(error))
                {
                }

                try
                {
                    run = await engine.BackupAsync(snapshot with { Throttle = Config.Throttle, SignedOutOfFuto = !HasSession }, (destination, activity) => platform.Post(() => Show(destination, activity, generation)), supportLog, () => shutDownInterrupted, cancellation);
                }
                catch (Exception error) when (pending is not null)
                {
                    supportLog?.Add("meta", "backup", $"attempt {attempt} ended: {ErrorMessage.Text(error, snapshot.ServerDisplayName) ?? error.Message}");
                    throw;
                }

                if (scheduled && generation == sessionGeneration && KeepsRetrying(snapshot, destinations) && RetryAfter(pending, run, started, snapshot.Schedule) is { } next)
                {
                    retry = next;
                    keepsLog = KeepsSupportLog(snapshot);
                }

                if (pending is not null || retry is not null)
                {
                    supportLog?.Add("meta", "backup", AttemptLine(attempt, run.Combined, retry));
                }
            }
            finally
            {
                if (supportLog is not null && !keepsLog)
                {
                    await supportLog.DisposeAsync();
                }
            }

            if (generation != sessionGeneration) return;
            if (shutDownInterrupted && run.Destinations.Any(result => result.Record.Status is BackupStatus.Incomplete))
            {
                UpdateConfig(config => Recording(config, run, supportLog) with { ActiveRunStartedAt = null });
                ShowCompletion(run.Combined);
                return;
            }

            if (retry is not null && KeepsRetrying(snapshot, destinations))
            {
                WaitToRetry(retry, run, keepsLog ? supportLog : null);
                return;
            }

            if (pending is not null)
            {
                run = FailedSince(run, pending.Failure.StartedAt);
            }

            UpdateConfig(config => Recording(config, run, supportLog) with { ActiveRunStartedAt = null });
            if (run.Destinations.Any(result => result.Destination == BackupDestination.Futo && result.Record.Status is BackupStatus.Failed && BackupFailureReasons.FromMessage(result.Record.Message) == BackupFailureReason.SignedOut))
            {
                await RefreshAccountAsync();
            }

            RecomputeNextRun();
            foreach (var result in run.Destinations)
            {
                AfterBackup(result.Destination, BackupRunOutcome.From(result.Record), scheduled);
            }

            ShowCompletion(run.Combined);
            completed = true;
        }
        catch (Exception error)
        {
            if (generation != sessionGeneration) return;
            if (error is EngineException { Error: EngineError.MissingMasterKey })
            {
                HasMasterKey = false;
            }

            if (shutDownInterrupted)
            {
                RecordInterruptedRun(destinations, started, DateTimeOffset.Now, supportLog);
                return;
            }

            var text = Message(error, destinations is [var only] ? only : BackupDestination.Futo);
            var status = ErrorMessage.IsCancellation(error) ? BackupStatus.Cancelled : BackupStatus.Failed;
            var finished = DateTimeOffset.Now;
            var from = status == BackupStatus.Failed ? pending?.Failure.StartedAt ?? started : started;
            var failed = new RunRecord { StartedAt = from, FinishedAt = finished, Status = status, Message = text };
            var run = Everywhere(destinations, failed);
            UpdateConfig(config => Recording(config, run, supportLog) with { ActiveRunStartedAt = null });
            foreach (var result in run.Destinations)
            {
                AfterBackup(result.Destination, BackupRunOutcome.From(error), scheduled);
            }

            ShowCompletion(failed);
        }
        finally
        {
            FinishOperation();
            if (scheduled && destinations.Contains(BackupDestination.Futo))
            {
                Report("Finished running schedule for 1 repositories", new() { ["lastFinished"] = DateTimeOffset.Now });
            }
        }

        if (completed)
        {
            await RefreshSnapshotsAsync();
        }
    }

    private bool KeepsRetrying(AppConfig snapshot, IReadOnlyList<BackupDestination> destinations) =>
        !shuttingDown && Destinations.SequenceEqual(destinations) && !Config.SchedulePaused && Config.Schedule == snapshot.Schedule && Config.ScheduleReference == snapshot.ScheduleReference;

    private bool KeepsSupportLog(AppConfig snapshot) =>
        Config.SupportModeShareWithFuto == snapshot.SupportModeShareWithFuto && Config.SupportModeIncludesPaths == snapshot.SupportModeIncludesPaths;

    private static RunEntry BackupEntry(RunRecord record, SupportLog? log, BackupDestination destination) =>
        RunEntry.FromBackup(record, log?.Path, log?.Code) with { Destination = DestinationLabel(destination) };

    private static AppConfig Recording(AppConfig config, BackupRun run, SupportLog? supportLog)
    {
        foreach (var result in run.Destinations)
        {
            config = config.WithLastRun(result.Destination, result.Record) with
            {
                Runs = RunHistory.Adding(config.Runs, BackupEntry(result.Record, supportLog, result.Destination)),
            };
        }

        return config;
    }

    private static AppConfig AddingRuns(AppConfig config, BackupRun run, SupportLog? supportLog) =>
        run.Destinations.Aggregate(config, (added, result) => added with { Runs = RunHistory.Adding(added.Runs, BackupEntry(result.Record, supportLog, result.Destination)) });

    private static BackupRun Everywhere(IReadOnlyList<BackupDestination> destinations, RunRecord record) =>
        new([.. destinations.DefaultIfEmpty(BackupDestination.Futo).Select(destination => new DestinationRun(destination, record))]);

    private static BackupRun FailedSince(BackupRun run, DateTimeOffset startedAt) =>
        new([.. run.Destinations.Select(result => result.Record.Status == BackupStatus.Failed ? result with { Record = result.Record with { StartedAt = startedAt } } : result)]);

    private BackupRetry? RetryAfter(BackupRetry? pending, BackupRun run, DateTimeOffset started, Schedule schedule)
    {
        if (!run.Destinations.All(result => BackupRetry.IsWorthRetrying(result.Record))) return null;
        if (BackupRetry.After(pending, run.Destinations[0].Record, started, schedule, DateTimeOffset.Now, TimeZoneInfo.Local, retryDelays) is not { } next) return null;
        return next with { Failure = run.Combined with { StartedAt = next.Failure.StartedAt } };
    }

    private static string AttemptLine(int attempt, RunRecord record, BackupRetry? retry)
    {
        var reason = record.Message is { } message ? $" ({message})" : "";
        return retry is null
            ? $"attempt {attempt} {record.Status.ToString().ToLowerInvariant()}{reason}, not trying again"
            : $"attempt {attempt} failed before restic read any data{reason}, trying again at {retry.At.ToString("O", CultureInfo.InvariantCulture)}";
    }

    private void WaitToRetry(BackupRetry retry, BackupRun run, SupportLog? log)
    {
        retryLog = log;
        retryRun = FailedSince(run, retry.Failure.StartedAt);
        Retry = retry;
        UpdateConfig(config => config with { ActiveRunStartedAt = null });
        Report("Retrying scheduled backup", new() { ["repositoryId"] = Config.RepositoryId, ["attempt"] = retry.Attempt, ["retryAt"] = retry.At, ["error"] = retry.Failure.Message });
    }

    private void EndRetry(bool notifies)
    {
        if (Retry is not { } retry) return;
        var log = retryLog;
        var run = retryRun ?? Everywhere([], retry.Failure);
        retryLog = null;
        retryRun = null;
        Retry = null;
        var failure = retry.Failure;
        UpdateConfig(config => Recording(config, run, log));
        RecomputeNextRun();
        if (notifies)
        {
            foreach (var result in run.Destinations)
            {
                AfterBackup(result.Destination, BackupRunOutcome.From(result.Record), true);
            }
        }

        ShowCompletion(failure);
        if (log is not null)
        {
            _ = log.DisposeAsync().AsTask();
        }
    }

    private Task AbandonRetryAsync()
    {
        if (Retry is { } retry)
        {
            var run = retryRun ?? Everywhere([], retry.Failure);
            UpdateConfig(config => AddingRuns(config, run, retryLog));
        }

        return ForgetRetryAsync();
    }

    private async Task ForgetRetryAsync()
    {
        Retry = null;
        retryRun = null;
        await CloseRetryLogAsync();
    }

    private async Task CloseRetryLogAsync()
    {
        var log = retryLog;
        retryLog = null;
        if (log is not null)
        {
            await log.DisposeAsync();
        }
    }

    private void RecordInterruptedRun(IReadOnlyList<BackupDestination> destinations, DateTimeOffset started, DateTimeOffset finished, SupportLog? supportLog)
    {
        var interrupted = new RunRecord { StartedAt = started, FinishedAt = finished, Status = BackupStatus.Incomplete };
        UpdateConfig(config => Recording(config, Everywhere(destinations, interrupted), supportLog) with { ActiveRunStartedAt = null });
        ShowCompletion(interrupted);
    }

    private void ShowCompletion(RunRecord record)
    {
        var detail = RunSummary.Detail(record);
        Completion = record.Status switch
        {
            BackupStatus.Warn => new Completion(Text.StatusBackedUpWithWarnings, record.Message ?? Text.StatusCouldNotReadSome, StatusTint.Caution),
            BackupStatus.Failed => new Completion(ConnectionFailures.IsOffline(record.Message) ? Text.StatusOffline : Text.StatusLastBackupFailed, record.Message ?? Text.StatusCheckConnection, StatusTint.Critical),
            BackupStatus.Cancelled => new Completion(Text.StatusBackupCancelled, Text.RunCancelledMessage, StatusTint.Neutral),
            BackupStatus.Incomplete => new Completion(Text.StatusBackupInterrupted, Text.RunInterruptedMessage, StatusTint.Caution),
            _ => new Completion(Text.RunBackupComplete, record.Message ?? (detail.Length > 0 ? detail : Text.StatusNoChanges), record.Message is null ? StatusTint.Success : StatusTint.Caution),
        };
    }

    private void AfterBackup(BackupDestination destination, BackupRunOutcome outcome, bool scheduled)
    {
        var view = Config.For(destination);
        switch (FailureNoticeStep.After(outcome, scheduled, Config.SendsFailureNotifications, Config.FailureNotifiedAtFor(destination) is not null, false))
        {
            case FailureNoticeStep.Post post:
                platform.ShowFailureNotification(FailureNotice.For(post.Reason, view.ServerName(), NextRun, DateTimeOffset.Now));
                UpdateConfig(config => config.WithFailureNotifiedAt(destination, DateTimeOffset.Now));
                break;
            case FailureNoticeStep.EndStreak:
                UpdateConfig(config => config.WithFailureNotifiedAt(destination, null));
                if (Enum.GetValues<BackupDestination>().All(other => Config.FailureNotifiedAtFor(other) is null))
                {
                    platform.WithdrawFailureNotifications();
                }

                break;
        }
    }

    public void Cancel()
    {
        if (operation is not { } running || Activity?.IsCancellable() == false) return;
        IsCancelling = true;
        running.Cancel();
        NotifyOperationChanged();
    }

    public void MarkShutDownInterrupted() => shutDownInterrupted = true;

    public void BeginShutDown(bool interrupted)
    {
        shuttingDown = true;
        if (interrupted)
        {
            MarkShutDownInterrupted();
        }

        NotifyOperationChanged();
    }

    public Task ShutDownAsync() => ShutDownAsync(interrupted: false);

    public async Task ShutDownAsync(bool interrupted)
    {
        settingsPersistenceClosed = true;
        BeginShutDown(interrupted);
        try
        {
            await scheduleReport.WaitAsync(TimeSpan.FromSeconds(5));
        }
        catch (TimeoutException)
        {
        }

        backupDeletion?.Cancel();
        storedKeyChecks?.Cancel();
        await AbandonRetryAsync();
        await StopRunningWorkAsync();
        try
        {
            await localReset;
        }
        catch (Exception)
        {
        }

        await FlushConfigAsync();
        Dispose();
    }

    public void Dispose()
    {
        foreach (var source in new[] { operation, login, storedKeyChecks, backupDeletion, unlocks, startupRotation })
        {
            source?.Dispose();
        }
    }

    public void RestoreSnapshot(BackupDestination source, Snapshot snapshot, string target) =>
        StartRestore(source, (engine, config, onActivity, support, cancellation) =>
            engine.RestoreAsync(config, snapshot.Id, RestorePlan.Items(snapshot.Paths, target, Style), onActivity, support, cancellation));

    public void RestoreSelection(BackupDestination source, Snapshot snapshot, IReadOnlyList<SnapshotEntry> selection, string target) =>
        StartRestore(source, (engine, config, onActivity, support, cancellation) =>
            engine.RestoreAsync(config, snapshot.Id, selection, target, onActivity, support, cancellation));

    private void StartRestore(BackupDestination source, Func<IBackupEngine, AppConfig, Action<EngineActivity>, ISupportLogSink?, CancellationToken, Task<IReadOnlyList<string>>> run)
    {
        if (shuttingDown) return;
        if (OperationRunning)
        {
            BusyRefusal = BusyText;
            return;
        }

        var refusal = RestoreRefusalFor(source);
        if (refusal is not null || engine is null)
        {
            LastError = refusal;
            return;
        }

        var snapshot = Config.For(source);
        var generation = sessionGeneration;
        Activity = ActivityPhase.Restoring;
        RestoredFolders = [];
        RestoreStartedAt = DateTimeOffset.Now;
        StartOperation(cancellation => RunRestoreAsync(engine, source, snapshot, generation, run, cancellation));
    }

    private async Task RunRestoreAsync(IBackupEngine engine, BackupDestination source, AppConfig snapshot, int generation, Func<IBackupEngine, AppConfig, Action<EngineActivity>, ISupportLogSink?, CancellationToken, Task<IReadOnlyList<string>>> run, CancellationToken cancellation)
    {
        var started = RestoreStartedAt ?? DateTimeOffset.Now;
        SupportLog? supportLog = null;
        IReadOnlyList<string> restored = [];
        var stoppedEarly = false;
        string? message = null;
        Exception? failure = null;
        BackupStatus status;
        try
        {
            supportLog = await StartSupportLogAsync(snapshot, "restore", started, cancellation);
            restored = await run(engine, snapshot, activity => platform.Post(() => Show(activity, generation)), supportLog, cancellation);
            status = BackupStatus.Complete;
        }
        catch (RestoreIncompleteException incomplete)
        {
            failure = incomplete;
            stoppedEarly = true;
            restored = incomplete.Restored;
            message = Message(incomplete, source);
            status = ErrorMessage.IsCancellation(incomplete.Cause) ? BackupStatus.Cancelled : BackupStatus.Incomplete;
        }
        catch (Exception error)
        {
            failure = error;
            message = Message(error, source);
            status = ErrorMessage.IsCancellation(error) ? BackupStatus.Cancelled : BackupStatus.Failed;
        }

        if (supportLog is not null)
        {
            await supportLog.DisposeAsync();
        }

        if (failure is not null && generation == sessionGeneration && source == BackupDestination.Futo && MayHaveEndedTheSession(failure))
        {
            await RefreshAccountAsync();
        }

        if (generation == sessionGeneration)
        {
            RestoreStoppedEarly = stoppedEarly;
            RestoredFolders = restored;
            if (message is not null && HasAccess(source))
            {
                LastError = message;
            }

            UpdateConfig(config => config with { Runs = RunHistory.Adding(config.Runs, new RunEntry(RunKind.Restore, status, started, DateTimeOffset.Now, message, supportLog?.Path, supportLog?.Code, DestinationLabel(source))) });
        }

        RestoreStartedAt = null;
        FinishOperation();
    }

    private async Task<SupportLog?> StartSupportLogAsync(AppConfig snapshot, string jobName, DateTimeOffset started, CancellationToken cancellation)
    {
        if (snapshot.SupportModeRunsRemaining is not > 0) return null;
        var jobId = Guid.NewGuid().ToString();
        SupportLogUploader? stream = null;
        if (snapshot.SupportModeShareWithFuto == true && Account?.StreamsSupportLogs == true && sessionToken is { } token)
        {
            try
            {
                var client = await account.ClientAsync(snapshot.ServerUrl, token, cancellation);
                var session = await client.CreateSupportSessionAsync(jobId, jobName, snapshot.SupportModeIncludesPaths == true, platform.AppVersion, cancellation);
                stream = new SupportLogUploader(client, session);
            }
            catch (Exception error) when (!ErrorMessage.IsCancellation(error))
            {
                Report("Failed to start support log streaming", new() { ["error"] = error });
            }
        }

        var logPath = Path.Combine(files.SupportLogDirectory, $"{started.ToLocalTime():yyyyMMdd-HHmmss}-{jobName}-{jobId}.ndjson");
        return new SupportLog(logPath, snapshot.SupportModeIncludesPaths == true ? null : new PathRedactor(), stream, () => DateTimeOffset.Now);
    }

    public Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(BackupDestination source, Snapshot snapshot, string path, CancellationToken cancellation)
    {
        if (engine is null) throw new PlainMessageException(missingHelperText ?? SetupIncomplete);
        return engine.ListDirectoryAsync(Config.For(source), snapshot.Id, path, cancellation);
    }

    public string Describe(Exception error, BackupDestination source) => Message(error, source) ?? error.Message;

    public void ChooseSnapshotSource(BackupDestination destination)
    {
        if (destination == BrowseDestination || !IsOn(destination)) return;
        var source = SnapshotSource;
        BrowseDestination = destination;
        ShowSnapshotSourceChange(source);
    }

    private void ShowSnapshotSourceChange(BackupDestination previous)
    {
        if (SnapshotSource == previous) return;
        Snapshots = [];
        SnapshotsLoad = SnapshotsLoad.NotLoaded;
        SnapshotsError = null;
        if (SignedIn)
        {
            _ = RefreshSnapshotsAsync();
        }
    }

    public async Task RefreshSnapshotsAsync()
    {
        var source = SnapshotSource;
        if (Config.RepositoryFor(source) is null) return;
        if (engine is null)
        {
            SnapshotsLoad = SnapshotsLoad.Failed;
            SnapshotsError = missingHelperText ?? SetupIncomplete;
            return;
        }

        var generation = sessionGeneration;
        var storage = Config.S3;
        bool Superseded() => generation != sessionGeneration || source != SnapshotSource || (source == BackupDestination.S3 && !ReferenceEquals(storage, Config.S3));
        if (snapshotsGeneration != generation)
        {
            snapshotsGeneration = generation;
            snapshotsShown = 0;
            snapshotsPending.Clear();
        }

        var request = ++snapshotsRequest;
        if (SnapshotsLoad != SnapshotsLoad.Loading)
        {
            snapshotsSettled = SnapshotsLoad;
        }

        snapshotsPending.Add(request);
        SnapshotsLoad = SnapshotsLoad.Loading;
        IReadOnlyList<Snapshot> result;
        try
        {
            result = await engine.SnapshotsAsync(Config.For(source));
        }
        catch (Exception error)
        {
            if (generation != sessionGeneration) return;
            if (Superseded())
            {
                snapshotsPending.Remove(request);
                return;
            }

            if (source == BackupDestination.Futo && MayHaveEndedTheSession(error))
            {
                await RefreshAccountAsync();
                if (generation != sessionGeneration) return;
            }

            snapshotsPending.Remove(request);
            var text = request > snapshotsShown && !ErrorMessage.IsCancellation(error) ? Message(error, source) : null;
            if (Superseded()) return;
            if (text is not null)
            {
                snapshotsShown = request;
                snapshotsSettled = SnapshotsLoad.Failed;
                SnapshotsError = text;
                if (snapshotsShown == request && HasAccess(source))
                {
                    LastError = text;
                }
            }

            SettleSnapshots();
            if (text is not null)
            {
                _ = RefreshStorageAsync();
            }

            return;
        }

        if (generation != sessionGeneration) return;
        snapshotsPending.Remove(request);
        if (Superseded()) return;
        var shown = request > snapshotsShown;
        if (shown)
        {
            snapshotsShown = request;
            snapshotsSettled = SnapshotsLoad.Loaded;
            SnapshotsError = null;
            if (snapshotsShown == request)
            {
                Snapshots = result;
            }
        }

        SettleSnapshots();
        if (shown)
        {
            _ = RefreshStorageAsync();
        }
    }

    private void SettleSnapshots() => SnapshotsLoad = snapshotsPending.Any(pending => pending > snapshotsShown) ? SnapshotsLoad.Loading : snapshotsSettled;

    public async Task<KeyChange> ChangeRecoveryKeyAsync(string newKey)
    {
        if (engine is null) return new KeyChange.Failed(missingHelperText ?? SetupIncomplete);
        if (!CanChangeRecoveryKey) return new KeyChange.Failed(BusyText);
        var check = await platform.ConfirmOwnerAsync(Text.KeyWantsToChange);
        if (check == OwnerCheck.Declined) return new KeyChange.Declined();
        if (check == OwnerCheck.Unavailable) return new KeyChange.Failed(OwnerUnavailableMessage);
        if (!CanChangeRecoveryKey) return new KeyChange.Failed(BusyText);
        var kept = Config.RememberedOnCurrentKey;
        string? earlierKey = null;
        if (kept.Count > 0)
        {
            var (current, failure) = await Task.Run(() => ReadRecoveryKey(storedOnly: true));
            if (current is null) return new KeyChange.Failed(failure ?? Text.ErrorMissingKey);
            earlierKey = RepositoryKeys.Fingerprint(current);
            if (await UpdateConfigOnDiskAsync(config => config.MarkingEarlierKey(kept, earlierKey)) is { } notSaved) return new KeyChange.Failed(notSaved);
        }

        void Unmark()
        {
            if (earlierKey is { } marked)
            {
                UpdateConfig(config => config.UnmarkingEarlierKey(kept, marked));
            }
        }

        if (!CanChangeRecoveryKey)
        {
            Unmark();
            return new KeyChange.Failed(BusyText);
        }

        var snapshot = Config;
        var generation = sessionGeneration;
        Activity = ActivityPhase.ChangingRecoveryKey;
        var change = Task.Run(() => engine.ChangeMasterKeyAsync(newKey, snapshot));
        operationTask = change;
        NotifyOperationChanged();
        try
        {
            var outcome = await change;
            FinishOperation();
            if (generation == sessionGeneration)
            {
                HasMasterKey = true;
                UpdateConfig(config => config with { RecoveryKeyConfirmedAt = DateTimeOffset.Now });
            }

            return new KeyChange.Changed(outcome);
        }
        catch (DestinationFailedException failed)
        {
            FinishOperation();
            Unmark();
            return new KeyChange.Failed(string.Format(CultureInfo.CurrentCulture, Text.DestinationLabelled, failed.Destination.Title(), KeyChangeFailure(failed.InnerException!, failed.Destination)));
        }
        catch (Exception error)
        {
            FinishOperation();
            if (error is not KeyRotationException { Error: KeyRotationError.RecoveryPending })
            {
                Unmark();
            }

            return new KeyChange.Failed(KeyChangeFailure(error, snapshot.DestinationsWithRepositories is [var only] ? only : BackupDestination.Futo));
        }
    }

    private string KeyChangeFailure(Exception error, BackupDestination destination) => error switch
    {
        KeyRotationException { Error: KeyRotationError.CurrentKeyNotFound } => Text.ErrorKeyNotFoundInBackup,
        KeyRotationException { Error: KeyRotationError.NewKeyRejected } => Text.ErrorKeyNotAccepted,
        KeyRotationException { Error: KeyRotationError.PasswordFileFailed } => Text.ErrorKeyPrepareFailed,
        KeyRotationException { Error: KeyRotationError.RecoveryPending } => Text.ErrorKeyChangeRecoveryPending,
        KeyRotationException => Text.ErrorKeyEarlierChange,
        _ => Message(error, destination) ?? Text.ErrorKeyChangeCancelled,
    };

    private async Task FinishPendingKeyRotationAsync()
    {
        if (engine is null || operationTask is not null) return;
        var generation = sessionGeneration;
        var snapshot = Config;
        var cancellation = startupRotation = new CancellationTokenSource();
        var finishing = Task.Run(() => engine.FinishPendingKeyRotationAsync(snapshot, cancellation.Token));
        startupRotationSettled = finishing;
        try
        {
            await finishing;
        }
        catch (Exception)
        {
        }

        if (generation != sessionGeneration || HasMasterKey) return;
        var stored = await Task.Run(engine.StoredMasterKey);
        if (generation == sessionGeneration && stored is not null)
        {
            HasMasterKey = true;
        }
    }

    public void StartBackupDeletion(BackupDestination destination = BackupDestination.Futo)
    {
        if (backupDeletion is not null || IsResetting || Config.RepositoryFor(destination) is not { } repositoryId) return;
        var linux = platform.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType;
        if (destination == BackupDestination.Futo && linux && SessionExpired)
        {
            if (BackupDeletion is BackupDeletionState.Idle)
            {
                BackupDeletion = new BackupDeletionState.Failed(Text.ErrorDeleteSessionExpired);
            }

            return;
        }

        var repositoryGone = linux && BackupDeletion is BackupDeletionState.PcStillLinked;
        DeletionTarget = destination;
        var cancellation = backupDeletion = new CancellationTokenSource();
        BackupDeletion = new BackupDeletionState.Starting();
        _ = destination == BackupDestination.S3 ? RunS3BackupDeletionAsync(cancellation) : RunBackupDeletionAsync(repositoryId, cancellation, repositoryGone);
    }

    private async Task AfterDeletingAsync(BackupDestination destination)
    {
        if (!Config.RetainsBackupBesides(destination))
        {
            await ResetLocallyAsync(false);
            return;
        }

        var source = SnapshotSource;
        if (destination == BackupDestination.S3)
        {
            DeleteS3Secret();
        }
        else
        {
            SignOutOfAccount();
        }

        UpdateConfig(config => config.Forgetting(destination));
        sessionGeneration++;
        RefreshSignedIn();
        ThisRepository = null;
        OtherDevices = [];
        RepositorySize = null;
        MissingOnService = false;
        ShowSnapshotSourceChange(source);
        _ = RefreshStorageAsync();
        BackupDeletion = new BackupDeletionState.Deleted();
    }

    public async Task ClearDeletedBackupAsync()
    {
        if (IsResetting || backupDeletion is not null) return;
        if (Config.RetainsBackupBesides(DeletionTarget))
        {
            await AfterDeletingAsync(DeletionTarget);
            return;
        }

        await ResetThisPcAsync();
    }

    private async Task RunBackupDeletionAsync(string repositoryId, CancellationTokenSource cancellation, bool repositoryGone)
    {
        var linux = platform.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType;
        var token = cancellation.Token;
        Task<bool> OpenAsync(Uri url)
        {
            if (linux) token.ThrowIfCancellationRequested();
            return platform.OpenAsync(url);
        }

        await StopRunningWorkAsync();

        try
        {
            var api = await account.ClientAsync(Config.ServerUrl, sessionToken, token);
            var telemetry = Config.TelemetryConsentedAt is not null ? new Telemetry(platform.Desktop.TelemetryClient) : null;
            var deletion = new Core.Engine.BackupDeletion(api, OpenAsync, telemetry, platform.AppVersion);
            var result = await deletion.RunAsync(repositoryId, step =>
            {
                var applied = linux ? new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously) : null;
                platform.Post(() =>
                {
                    if (backupDeletion != cancellation || (applied is not null && token.IsCancellationRequested))
                    {
                        applied?.SetCanceled(token);
                        return;
                    }

                    BackupDeletion = step switch
                    {
                        BackupDeletionStep.ConfirmingInBrowser confirming => new BackupDeletionState.ConfirmingInBrowser(confirming.Url),
                        _ => new BackupDeletionState.RemovingThisPc(),
                    };
                    applied?.SetResult();
                });
                return applied?.Task ?? Task.CompletedTask;
            }, token);
            backupDeletion = null;
            switch (result)
            {
                case BackupDeletionResult.ConnectionKeepsRepositories keeps:
                    BackupDeletion = new BackupDeletionState.PcStillLinked(keeps.Repositories, null);
                    break;
                default:
                    await AfterDeletingAsync(BackupDestination.Futo);
                    break;
            }
        }
        catch (Exception error)
        {
            if (linux && error is YuccaApiException { StatusCode: 401 }) ExpireSession();
            backupDeletion = null;
            BackupDeletion = error switch
            {
                OperationCanceledException => new BackupDeletionState.Idle(),
                BackupDeletionException { Error: BackupDeletionError.ConnectionNotDeleted or BackupDeletionError.ConnectionUnreachable } deletion => new BackupDeletionState.PcStillLinked([], deletion.Detail),
                BackupDeletionException => new BackupDeletionState.Failed(error.Message),
                YuccaApiException { StatusCode: 401 } when linux && (repositoryGone || BackupDeletion is BackupDeletionState.RemovingThisPc) => new BackupDeletionState.PcStillLinked([], Text.ErrorDeleteConnectionSessionExpired),
                YuccaApiException { StatusCode: 401 } => new BackupDeletionState.Failed(Text.ErrorDeleteSessionExpired),
                _ => Message(error) is { } text ? new BackupDeletionState.Failed(text) : new BackupDeletionState.Idle(),
            };
        }
        finally
        {
            SettleBusyRefusal();
        }
    }

    private async Task RunS3BackupDeletionAsync(CancellationTokenSource cancellation)
    {
        await StopRunningWorkAsync();
        try
        {
            if (engine is null) throw new EngineException(EngineError.MissingHelper);
            BackupDeletion = new BackupDeletionState.DeletingFromStorage();
            await engine.DeleteS3RepositoryAsync(Config.For(BackupDestination.S3), cancellation.Token);
            backupDeletion = null;
            await AfterDeletingAsync(BackupDestination.S3);
        }
        catch (Exception error)
        {
            backupDeletion = null;
            BackupDeletion = error is OperationCanceledException || Message(error, BackupDestination.S3) is not { } text ? new BackupDeletionState.Idle() : new BackupDeletionState.Failed(text);
        }
        finally
        {
            SettleBusyRefusal();
        }
    }

    public void CancelBackupDeletion()
    {
        if (platform.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType && BackupDeletion is BackupDeletionState.RemovingThisPc) return;
        backupDeletion?.Cancel();
    }

    public void DismissBackupDeletion()
    {
        if (backupDeletion is null)
        {
            BackupDeletion = new BackupDeletionState.Idle();
        }
    }

    public async Task<bool> ResetThisPcAsync()
    {
        if (IsResetting || backupDeletion is not null) return false;
        await ResetLocallyAsync(true);
        return true;
    }

    private async Task StopRunningWorkAsync()
    {
        loginGeneration++;
        onboardingGeneration++;
        login?.Cancel();
        login = null;
        unlocks?.Cancel();
        unlocks = null;
        startupRotation?.Cancel();
        startupRotation = null;
        var running = Task.WhenAll(operationTask ?? Task.CompletedTask, unlocksSettled, startupRotationSettled, secretWrites);
        operation?.Cancel();
        try
        {
            await running;
        }
        catch (Exception)
        {
        }

        await secretWrites;
    }

    private Task ResetLocallyAsync(bool signingOut) => localReset = RunLocalResetAsync(signingOut);

    private async Task RunLocalResetAsync(bool signingOut)
    {
        IsResetting = true;
        platform.WithdrawFailureNotifications();
        await StopRunningWorkAsync();
        await ForgetRetryAsync();
        IAccountApi? api = null;
        if (signingOut && sessionToken is { } token)
        {
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(8));
                api = await account.ClientAsync(Config.ServerUrl, token, deadline.Token);
            }
            catch (Exception)
            {
            }
        }

        StructuredLog? log = null;
        if (Config.TelemetryConsentedAt is not null)
        {
            log = new Telemetry(platform.Desktop.TelemetryClient).Log("Unlink this PC", Config.RepositoryId is { } id ? new Dictionary<string, object?> { ["repositoryId"] = id } : [], platform.AppVersion);
        }

        await FlushConfigAsync();
        var reset = new PcReset(files, account.Secrets);
        var clearLinuxData = platform.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType;
        var failed = await Task.Run(() => reset.RunAsync(api, log, clearLinuxData));
        ReturnToFirstScreen();
        if (failed.Count > 0)
        {
            ConfigLoadFailure = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotRemoveEverything, string.Join(", ", failed.Select(item => item.Title())));
        }

        IsResetting = false;
        SettleBusyRefusal();
    }

    private void ReturnToFirstScreen()
    {
        sessionToken = null;
        sessionGeneration++;
        onboardingGeneration++;
        loginGeneration++;
        Config = AppConfig.Defaults(platform.ComputerName, platform.Home, platform.Desktop);
        Account = null;
        Login = new LoginState.Idle();
        FinishOperation();
        Snapshots = [];
        SnapshotsLoad = SnapshotsLoad.NotLoaded;
        LastError = null;
        SignedIn = false;
        HasSession = false;
        HasMasterKey = false;
        SessionExpired = false;
        RestoredFolders = [];
        RecoveryKeyStep = null;
        HoldRecoveryKey(null);
        ConfigLoadFailure = null;
        configNeedsMovingAside = false;
        needsProductionSignOut = false;
        savedServerUrl = null;
        BackupDeletion = new BackupDeletionState.Idle();
        RepositorySize = null;
        RepositorySizeEstimated = false;
        OtherDevices = [];
        MissingOnService = false;
        SetupDestination = BackupDestination.Futo;
        BrowseDestination = BackupDestination.Futo;
        DestinationProgress = new Dictionary<BackupDestination, BackupProgress>();
        WaitingDestinations = [];
        RecomputeNextRun();
        ResetAnnouncements();
    }

    private void StartOperation(Func<CancellationToken, Task> run)
    {
        var cancellation = operation = new CancellationTokenSource();
        var start = new Task<Task>(() => run(cancellation.Token));
        operationTask = start.Unwrap();
        NotifyOperationChanged();
        start.RunSynchronously();
    }

    private void FinishOperation()
    {
        Activity = null;
        Progress = null;
        Speed = null;
        Restore = null;
        DestinationProgress = new Dictionary<BackupDestination, BackupProgress>();
        WaitingDestinations = [];
        destinationActivities.Clear();
        operation = null;
        operationTask = null;
        IsCancelling = false;
        RefreshWaiting();
        SettleBusyRefusal();
        NotifyOperationChanged();
    }

    private void NotifyOperationChanged()
    {
        OnPropertyChanged(nameof(CanBackUpNow));
        OnPropertyChanged(nameof(CanCancelActivity));
        OnPropertyChanged(nameof(CanRestore));
        OnPropertyChanged(nameof(RestoreUnavailableReason));
        OnPropertyChanged(nameof(CanChangeRecoveryKey));
        OnPropertyChanged(nameof(RecoveryKeyChangeBlocker));
        OnPropertyChanged(nameof(NextBackupText));
    }

    private void Show(BackupDestination destination, EngineActivity activity, int generation)
    {
        if (operationTask is null || generation != sessionGeneration) return;
        if (activity is EngineActivity.Waiting)
        {
            destinationActivities.Remove(destination);
            WaitingDestinations = [.. WaitingDestinations.Where(waiting => waiting != destination), destination];
        }
        else if (activity is EngineActivity.Done)
        {
            if (destinationActivities.Remove(destination) && destinationActivities.Count > 0)
            {
                Progress = null;
                Show(BackupActivity.Combined(destinationActivities), generation);
            }
        }
        else
        {
            if (WaitingDestinations.Contains(destination))
            {
                destinationActivities.Clear();
                Progress = null;
                WaitingDestinations = [.. WaitingDestinations.Where(waiting => waiting != destination)];
            }

            destinationActivities[destination] = activity;
            Show(BackupActivity.Combined(destinationActivities), generation);
        }

        DestinationProgress = destinationActivities
            .Where(pair => pair.Value is EngineActivity.BackingUp)
            .ToDictionary(pair => pair.Key, pair => ((EngineActivity.BackingUp)pair.Value).Progress);
    }

    private void Show(EngineActivity activity, int generation)
    {
        if (operationTask is null || generation != sessionGeneration) return;
        var phase = activity.Phase();
        if (Activity != phase)
        {
            Activity = phase;
        }

        switch (activity)
        {
            case EngineActivity.BackingUp backingUp:
                Progress = backingUp.Progress;
                Speed = backingUp.Speed;
                break;
            case EngineActivity.Restoring restoring:
                Restore = restoring.Step;
                Speed = null;
                break;
            default:
                Speed = null;
                break;
        }
    }

    private void ReportRepositoryChange()
    {
        if (!IsOn(BackupDestination.Futo) || Config.RepositoryId is not { } repositoryId) return;
        Report("Updated repository", new() { ["repositoryId"] = repositoryId, ["pathCount"] = Config.Folders.Count });
    }
}
