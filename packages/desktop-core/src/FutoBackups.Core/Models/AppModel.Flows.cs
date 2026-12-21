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
    private Task unlocksSettled = Task.CompletedTask;
    private CancellationTokenSource? startupRotation;
    private Task startupRotationSettled = Task.CompletedTask;
    private Task secretWrites = Task.CompletedTask;
    private Task localReset = Task.CompletedTask;
    private SupportLog? retryLog;
    private readonly List<Task> finishingSupportLogs = [];
    private readonly Dictionary<string, SupportLog> openSupportLogs = new(StringComparer.Ordinal);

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

        if (HasSession && !SignedIn && Login is LoginState.Failed)
        {
            ContinueSetup();
            return;
        }

        var generation = ++loginGeneration;
        var cancellation = login = new CancellationTokenSource();
        string? token = null;
        try
        {
            var server = Config.ServerUrl;
            var authorization = await account.StartDeviceAuthorizationAsync(server, cancellation.Token);
            if (generation != loginGeneration) return;
            var url = new Uri(authorization.VerificationUriComplete ?? authorization.VerificationUri);
            Login = new LoginState.Waiting(authorization.UserCode, url);
            await platform.OpenAsync(url);
            token = await account.WaitForTokenAsync(server, authorization, Config.Host, cancellation.Token);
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
                RevokeToken(server, token, Task.CompletedTask);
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
            if (SignedIn)
            {
                if (!MissingOnService)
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
            var text = Message(error, token);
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
        if (SignedIn && RecoveryKeyStep is RecoveryKeyStep.ImportKey)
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
        var token = sessionToken;
        try
        {
            var repositories = await engine.RepositoriesOfThisTypeAsync(Config);
            var storedKey = HasMasterKey ? engine.StoredMasterKey() : null;
            if (generation != onboardingGeneration || !HasSession) return null;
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
            if (generation != onboardingGeneration || !HasSession) return null;
            return Message(error, token);
        }
    }

    public string? RecoveryKey() => ReadRecoveryKey().Key;

    public RecoveryKeyRead ReadRecoveryKey() => ReadRecoveryKey(Config.RepositoryId is not null);

    public Task<RecoveryKeyRead> ReadRecoveryKeyAsync() => Config.RepositoryId is not null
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
        if (!HasSession || key is null || !RepositoryKeys.Matches(input, key)) return false;
        HasMasterKey = true;
        MarkRecoveryKeyConfirmed();
        return true;
    }

    public async Task<string?> ImportRecoveryKeyAsync(string input)
    {
        if (!IsRecoveringLostKey || Config.RepositoryId is not { } repositoryId) return Text.ErrorAlreadyHasRecoveryKey;
        if (RepositoryKeys.NormalizedMasterKey(input) is not { } normalized) return Text.ErrorInvalidRecoveryKey;
        var attempt = await UnlockRepositoryAsync(repositoryId, normalized, false);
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

        var attempt = await UnlockRepositoryAsync(repository.Id, storedKey, true);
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
        EnteredKeyChecks = new Dictionary<string, StoredKeyCheck>();
        var attempt = await UnlockRepositoryAsync(repository.Id, normalized, false);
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
        if (Config.RepositoryId is not null) return Text.ErrorAlreadyHasBackup;
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        return await ImportKeyAndStartAsync(input, generation);
    }

    private async Task<string?> ImportKeyAndStartAsync(string key, int generation)
    {
        await StopStoredKeyChecksAsync();
        if (generation != onboardingGeneration || !HasSession) return null;
        await StopUnlocksAsync();
        if (generation != onboardingGeneration || !HasSession) return null;
        try
        {
            if (!await ImportWhileCurrentAsync(key, generation)) return null;
        }
        catch (Exception error)
        {
            return ErrorMessage.Text(error, Config.ServerDisplayName);
        }

        HasMasterKey = true;
        HoldRecoveryKey(null);
        MarkRecoveryKeyConfirmed(false);
        return null;
    }

    private Task<bool> ImportWhileCurrentAsync(string key, int generation) => ChangeSecretsAsync(async () =>
    {
        if (generation != onboardingGeneration || !HasSession) return false;
        var replaced = await Task.Run(() => ReplaceMasterKey(key));
        if (generation == onboardingGeneration && HasSession) return true;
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

    private async Task<UnlockAttempt> UnlockRepositoryAsync(string repositoryId, string key, bool isStored)
    {
        var generation = ++onboardingGeneration;
        if (engine is null) return new UnlockAttempt(UnlockKind.Failed, Message: missingHelperText ?? SetupIncomplete);
        await StopStoredKeyChecksAsync();
        if (generation != onboardingGeneration || !HasSession) return new UnlockAttempt(UnlockKind.Superseded);
        var token = sessionToken;
        Report("Running repository import", new() { ["repositoryId"] = repositoryId });
        try
        {
            var cancellation = unlocks ??= new CancellationTokenSource();
            var unlocking = engine.UnlockExistingRepositoryAsync(repositoryId, key, isStored, Config, cancellation.Token);
            unlocksSettled = Task.WhenAll(unlocksSettled, unlocking);
            var unlock = await unlocking;
            if (generation != onboardingGeneration || !HasSession) return new UnlockAttempt(UnlockKind.Superseded);
            if (unlock == ExistingBackupUnlock.Unlocked && !await ImportWhileCurrentAsync(key, generation))
            {
                return new UnlockAttempt(UnlockKind.Superseded);
            }

            if (isStored)
            {
                SetStoredKeyCheck(repositoryId, unlock == ExistingBackupUnlock.Unlocked ? StoredKeyCheck.Opens : StoredKeyCheck.DoesNotOpen);
            }

            Report("Finished repository import", unlock == ExistingBackupUnlock.Unlocked
                ? new() { ["repositoryId"] = repositoryId }
                : new() { ["repositoryId"] = repositoryId, ["error"] = "wrong recovery key" });
            return new UnlockAttempt(UnlockKind.Finished, unlock);
        }
        catch (Exception error)
        {
            if (generation != onboardingGeneration || !HasSession) return new UnlockAttempt(UnlockKind.Superseded);
            Report("Finished repository import", new() { ["repositoryId"] = repositoryId, ["error"] = error });
            return Message(error, token) is { } text ? new UnlockAttempt(UnlockKind.Failed, Message: text) : new UnlockAttempt(UnlockKind.Superseded);
        }
    }

    private async Task ContinueRepositoryAsync(RemoteRepository repository)
    {
        HasMasterKey = true;
        HoldRecoveryKey(null);
        UpdateConfig(config => config with
        {
            RepositoryId = repository.Id,
            AccountId = Account?.Id ?? config.AccountId,
            RecoveryKeyConfirmedAt = DateTimeOffset.Now,
            WriteOnce = repository.Worm,
        });
        RecoveryKeyStep = null;
        SignedIn = true;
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
                await engine.CheckKeyAsync(key, repositoryIds, Config, (id, check) => platform.Post(() =>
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

    private Task ForgetSignInAsync(string? expectedToken = null) => ChangeSecretsAsync(async () =>
    {
        try
        {
            if (expectedToken is null)
            {
                await account.Secrets.DeleteAsync(SecretKey.AccessToken);
            }
            else
            {
                await ForgetStoredTokenAsync(expectedToken);
            }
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
            await ForgetStoredTokenAsync(token);
        }
        catch (Exception)
        {
            if (login is null && Login is LoginState.Idle)
            {
                Login = new LoginState.Failed(Text.ErrorCouldNotRemoveSignIn);
            }
        }
    }

    private Task ForgetStoredTokenAsync(string token) => Task.Run(async () =>
    {
        if (account.Secrets.Get(SecretKey.AccessToken) == token)
        {
            await account.Secrets.DeleteAsync(SecretKey.AccessToken);
        }
    });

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

        if (Config.RepositoryId is null && !HasMasterKey)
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

        RecoveryKeyStep = null;
        if (engine is null)
        {
            Login = new LoginState.Failed(missingHelperText ?? SetupIncomplete);
            return;
        }

        Login = new LoginState.Finishing();
        _ = SetUpRepositoryAsync(offeringExistingRepositories, loginGeneration);
    }

    private async Task SetUpRepositoryAsync(bool offeringExisting, int generation)
    {
        var token = sessionToken;
        var cancellation = login = new CancellationTokenSource();
        try
        {
            await SettledAsync(signOutStop, stopGraces.SignOut + stopGraces.Settle, cancellation.Token);
            var setup = await engine!.SetUpRepositoryAsync(Config, offeringExisting, cancellation.Token);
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
                    UpdateConfig(config => config with
                    {
                        RepositoryId = ready.RepositoryId,
                        AccountId = config.RepositoryId == ready.RepositoryId ? config.AccountId : Account?.Id ?? config.AccountId,
                        WriteOnce = config.RepositoryId == ready.RepositoryId ? config.WriteOnce : null,
                    });
                    SignedIn = true;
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

            Login = Message(error, token) is { } text ? new LoginState.Failed(text) : new LoginState.Idle();
        }
    }

    public void Logout()
    {
        var serverUrl = Config.ServerUrl;
        var token = sessionToken;
        var stopping = signOutStop = operationTask ?? Task.CompletedTask;
        sessionToken = null;
        sessionGeneration++;
        onboardingGeneration++;
        operation?.Stop(stopGraces.SignOut);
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
        RevokeToken(serverUrl, token, stopping);
    }

    private void RevokeToken(Uri server, string token, Task stopping) => tokenRevocation = Task.Run(async () =>
    {
        await SettledAsync(stopping, stopGraces.SignOut + stopGraces.Settle, CancellationToken.None);
        try
        {
            var client = await account.ClientAsync(server, token);
            await client.LogoutAsync();
        }
        catch (Exception)
        {
        }
    });

    public void FinishOnboarding(IReadOnlyList<string> folders, RetentionPreset retention, bool backUpNow)
    {
        UpdateConfig(config => config.CompletingOnboarding(folders, DateTimeOffset.Now, Style) with { Retention = config.IsWriteOnce ? SnapshotRetention.KeepAll : retention.Retention() });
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
        Login = new LoginState.Finishing();
        _ = SetUpRepositoryAsync(false, loginGeneration);
    }

    public void BackUpNow(bool scheduled = false)
    {
        if (shuttingDown || Activity is not null || operationTask is not null || IsResetting || backupDeletion is not null) return;
        string? refusal = null;
        if (engine is null)
        {
            refusal = missingHelperText;
        }
        else if (!HasSession)
        {
            refusal = Text.CommonNotSignedIn;
        }
        else if (!SignedIn)
        {
            refusal = Text.ErrorFinishSetupFirst;
        }
        else if (IsMissingRecoveryKey)
        {
            refusal = ErrorMessage.Text(new EngineException(EngineError.MissingMasterKey), Config.ServerDisplayName);
        }
        else if (Config.RepositoryId is null)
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
        var previousError = LastError;
        LastError = null;
        UpdateConfig(config => config with { ActiveRunStartedAt = DateTimeOffset.Now });
        if (scheduled)
        {
            Report("Running schedule for 1 repositories", new() { ["lastRun"] = DateTimeOffset.Now, ["repositories"] = new[] { snapshot.RepositoryId } });
        }

        StartOperation(stop => RunBackupAsync(engine, snapshot, generation, scheduled, previousError, stop.Requested, stop.Kill));
    }

    private async Task RunBackupAsync(IBackupEngine engine, AppConfig snapshot, int generation, bool scheduled, string? previousError, CancellationToken cancellation, CancellationToken kill)
    {
        var started = DateTimeOffset.Now;
        string? token = null;
        var pending = Retry;
        var supportLog = retryLog;
        Retry = null;
        retryLog = null;
        BackupRetry? retry = null;
        var keepsLog = false;
        RunRecord? finalRun = null;
        var completed = false;
        var attempt = (pending?.Attempt ?? 0) + 1;
        try
        {
            RunRecord record;
            using (snapshot.KeepsAwake ? platform.KeepAwake() : null)
            {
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
                    token = sessionToken;
                    record = await engine.BackupAsync(snapshot with { Throttle = Config.Throttle }, activity => platform.Post(() => Show(activity, generation)), supportLog, () => shutDownInterrupted, cancellation, kill);
                }
                catch (Exception error) when (pending is not null)
                {
                    supportLog?.Add("meta", "backup", $"attempt {attempt} ended: {ErrorMessage.Text(error, snapshot.ServerDisplayName) ?? error.Message}");
                    throw;
                }

                if (record.SnapshotCleanupWarning is null && pending?.Failure.SnapshotCleanupWarning is { } warning)
                {
                    record = record with { SnapshotCleanupWarning = warning };
                }

                if (scheduled && generation == sessionGeneration && KeepsRetrying(snapshot) && BackupRetry.After(pending, record, started, snapshot.Schedule, DateTimeOffset.Now, TimeZoneInfo.Local, retryDelays) is { } next)
                {
                    retry = next;
                    keepsLog = KeepsSupportLog(snapshot);
                }

                if (pending is not null || retry is not null)
                {
                    supportLog?.Add("meta", "backup", AttemptLine(attempt, record, retry));
                }
            }

            finalRun = record;
            if (generation != sessionGeneration) return;
            if (record.DiskSnapshotsWorked is not null || Config.DiskSnapshotsWorked is not null)
            {
                UpdateConfig(config => config with { DiskSnapshotsWorked = DiskSnapshotPlan.KeepInScope(record.DiskSnapshotsWorked, config.Folders, config.Excludes, Style) });
            }

            if (shutDownInterrupted && record.Status is BackupStatus.Incomplete)
            {
                RecordInterruptedRun(record.StartedAt, record.FinishedAt, supportLog, record.SnapshotCleanupWarning);
                return;
            }

            if (retry is not null && KeepsRetrying(snapshot))
            {
                WaitToRetry(retry, keepsLog ? supportLog : null);
                if (keepsLog) supportLog = null;
                return;
            }

            if (pending is not null && record.Status == BackupStatus.Failed)
            {
                record = record with { StartedAt = pending.Failure.StartedAt };
                finalRun = record;
            }

            var result = RecordBackup(record, BackupRunOutcome.From(record), supportLog, token);
            if (result.Outcome is BackupRunOutcome.Failed { Reason: BackupFailureReason.SignedOut })
            {
                await RefreshAccountAsync(token);
                if (generation != sessionGeneration) return;
                if (SessionReplaced(token))
                {
                    result = SupersededBackup(record);
                    UpdateConfig(config => ReferenceEquals(config.LastRun, record) ? config with { LastRun = result.Record } : config);
                }
            }

            RecomputeNextRun();
            AfterBackup(result.Outcome, scheduled);
            ShowCompletion(result.Record);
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
                var interrupted = new RunRecord { StartedAt = started, FinishedAt = DateTimeOffset.Now, Status = BackupStatus.Incomplete, SnapshotCleanupWarning = pending?.Failure.SnapshotCleanupWarning };
                finalRun = interrupted;
                RecordInterruptedRun(interrupted.StartedAt, interrupted.FinishedAt, supportLog, interrupted.SnapshotCleanupWarning);
                return;
            }

            var text = Message(error, token);
            var status = ErrorMessage.IsCancellation(error) ? BackupStatus.Cancelled : BackupStatus.Failed;
            var finished = DateTimeOffset.Now;
            var from = status == BackupStatus.Failed ? pending?.Failure.StartedAt ?? started : started;
            var failed = new RunRecord
            {
                StartedAt = from,
                FinishedAt = finished,
                Status = status,
                Message = text,
                SnapshotCleanupWarning = pending?.Failure.SnapshotCleanupWarning,
            };
            finalRun = failed;
            var result = RecordBackup(failed, BackupRunOutcome.From(error), supportLog, token);
            AfterBackup(result.Outcome, scheduled);
            ShowCompletion(result.Record);
        }
        finally
        {
            try
            {
                if (supportLog is not null) await FinishSupportLogAsync(supportLog, snapshot, finalRun, previousError);
            }
            finally
            {
                FinishOperation();
            }

            if (scheduled)
            {
                Report("Finished running schedule for 1 repositories", new() { ["lastFinished"] = DateTimeOffset.Now });
            }
        }

        if (completed)
        {
            await RefreshSnapshotsAsync(CancellationToken.None);
        }
    }

    private bool SessionReplaced(string? token) => sessionToken is not null && token != sessionToken;

    private static (RunRecord Record, BackupRunOutcome Outcome) SupersededBackup(RunRecord record) =>
        (record with { Message = Text.NotificationStopped }, new BackupRunOutcome.Failed(BackupFailureReason.Other));

    private (RunRecord Record, BackupRunOutcome Outcome) RecordBackup(RunRecord record, BackupRunOutcome outcome, SupportLog? log, string? token)
    {
        var entry = BackupEntry(record, log);
        if (SessionReplaced(token) && outcome is BackupRunOutcome.Failed { Reason: BackupFailureReason.SignedOut })
        {
            (record, outcome) = SupersededBackup(record);
        }

        UpdateConfig(config => config with
        {
            LastRun = record,
            LastDiskSnapshotFallback = record.Status is BackupStatus.Complete or BackupStatus.Warn ? record.DiskSnapshotFallback : config.LastDiskSnapshotFallback,
            ActiveRunStartedAt = null,
            Runs = RunHistory.Adding(config.Runs, entry),
        });
        return (record, outcome);
    }

    private bool KeepsRetrying(AppConfig snapshot) =>
        !shuttingDown && HasSession && !Config.SchedulePaused && Config.Schedule == snapshot.Schedule && Config.ScheduleReference == snapshot.ScheduleReference;

    private bool KeepsSupportLog(AppConfig snapshot) =>
        Config.SupportModeShareWithFuto == snapshot.SupportModeShareWithFuto && Config.SupportModeIncludesPaths == snapshot.SupportModeIncludesPaths;

    private static RunEntry BackupEntry(RunRecord record, SupportLog? log) =>
        RunEntry.FromBackup(record, log?.Path, log?.Code);

    private static string AttemptLine(int attempt, RunRecord record, BackupRetry? retry)
    {
        var reason = (record.Message ?? record.DiskSnapshotFallback?.Reason) is { } message ? $" ({message})" : "";
        return retry is null
            ? $"attempt {attempt} {record.Status.ToString().ToLowerInvariant()}{reason}, not trying again"
            : $"attempt {attempt} failed before restic read any data{reason}, trying again at {retry.At.ToString("O", CultureInfo.InvariantCulture)}";
    }

    private void WaitToRetry(BackupRetry retry, SupportLog? log)
    {
        retryLog = log;
        Retry = retry;
        UpdateConfig(config => config with { ActiveRunStartedAt = null });
        Report("Retrying scheduled backup", new() { ["repositoryId"] = Config.RepositoryId, ["attempt"] = retry.Attempt, ["retryAt"] = retry.At, ["error"] = retry.Failure.Message });
    }

    private void EndRetry(bool notifies)
    {
        if (Retry is not { } retry) return;
        var log = retryLog;
        retryLog = null;
        Retry = null;
        var failure = retry.Failure;
        UpdateConfig(config => config with { LastRun = failure, Runs = RunHistory.Adding(config.Runs, BackupEntry(failure, log)) });
        RecomputeNextRun();
        if (notifies)
        {
            AfterBackup(BackupRunOutcome.From(failure), true);
        }

        ShowCompletion(failure);
        if (log is not null)
        {
            _ = FinishSupportLogAsync(log, Config, failure, LastError);
        }
    }

    private Task AbandonRetryAsync()
    {
        if (Retry is { } retry)
        {
            UpdateConfig(config => config with { Runs = RunHistory.Adding(config.Runs, BackupEntry(retry.Failure, retryLog)) });
        }

        return ForgetRetryAsync();
    }

    private async Task ForgetRetryAsync()
    {
        var failure = Retry?.Failure;
        Retry = null;
        await CloseRetryLogAsync(failure);
    }

    private async Task CloseRetryLogAsync(RunRecord? failure = null)
    {
        var log = retryLog;
        retryLog = null;
        if (log is not null)
        {
            await FinishSupportLogAsync(log, Config, failure ?? Retry?.Failure, LastError);
        }
    }

    private void RecordInterruptedRun(DateTimeOffset started, DateTimeOffset finished, SupportLog? supportLog, string? cleanupWarning)
    {
        var interrupted = new RunRecord { StartedAt = started, FinishedAt = finished, Status = BackupStatus.Incomplete, SnapshotCleanupWarning = cleanupWarning };
        UpdateConfig(config => config with
        {
            ActiveRunStartedAt = null,
            LastRun = interrupted,
            Runs = RunHistory.Adding(config.Runs, BackupEntry(interrupted, supportLog)),
        });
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

    private void AfterBackup(BackupRunOutcome outcome, bool scheduled)
    {
        switch (FailureNoticeStep.After(outcome, scheduled, Config.SendsFailureNotifications, Config.FailureNotifiedAt is not null, false))
        {
            case FailureNoticeStep.Post post:
                platform.ShowFailureNotification(FailureNotice.For(post.Reason, Config.ServerName(), NextRun, DateTimeOffset.Now));
                UpdateConfig(config => config with { FailureNotifiedAt = DateTimeOffset.Now });
                break;
            case FailureNoticeStep.EndStreak:
                platform.WithdrawFailureNotifications();
                UpdateConfig(config => config with { FailureNotifiedAt = null });
                break;
        }
    }

    public void Cancel()
    {
        if (operation is not { } running || Activity?.IsCancellable() == false) return;
        IsCancelling = true;
        running.Stop(stopGraces.Cancel);
        NotifyOperationChanged();
    }

    public void MarkShutDownInterrupted()
    {
        shutDownInterrupted = true;
        operation?.Stop(stopGraces.SystemShutDown);
    }

    public void BeginShutDown(bool interrupted)
    {
        shuttingDown = true;
        if (interrupted)
        {
            MarkShutDownInterrupted();
        }

        operation?.Stop(ShutDownGrace);
        NotifyOperationChanged();
    }

    private TimeSpan ShutDownGrace => shutDownInterrupted ? stopGraces.SystemShutDown : stopGraces.Quit;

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
        await StopRunningWorkAsync(ShutDownGrace, bounded: true);
        await Task.WhenAll(finishingSupportLogs);
        try
        {
            await localReset;
        }
        catch (Exception)
        {
        }

        await SettledAsync(tokenRevocation, stopGraces.Settle, CancellationToken.None);
        await FlushConfigAsync();
        Dispose();
    }

    public void Dispose()
    {
        operation?.Dispose();
        foreach (var source in new[] { login, storedKeyChecks, backupDeletion, unlocks, startupRotation })
        {
            source?.Dispose();
        }
    }

    public void RestoreSnapshot(Snapshot snapshot, string target) =>
        StartRestore((engine, config, onActivity, support, cancellation) =>
            engine.RestoreAsync(config, snapshot.Id, RestorePlan.Items(snapshot.Paths, target, Style), onActivity, support, cancellation));

    public void RestoreSelection(Snapshot snapshot, IReadOnlyList<SnapshotEntry> selection, string target) =>
        StartRestore((engine, config, onActivity, support, cancellation) =>
            engine.RestoreAsync(config, snapshot.Id, selection, target, onActivity, support, cancellation));

    private void StartRestore(Func<IBackupEngine, AppConfig, Action<EngineActivity>, ISupportLogSink?, CancellationToken, Task<IReadOnlyList<string>>> run)
    {
        if (shuttingDown) return;
        if (OperationRunning)
        {
            BusyRefusal = BusyText;
            return;
        }

        var refusal = RestoreRefusal;
        if (refusal is not null || engine is null)
        {
            LastError = refusal;
            return;
        }

        var snapshot = Config;
        var generation = sessionGeneration;
        Activity = ActivityPhase.Restoring;
        RestoredFolders = [];
        RestoreStartedAt = DateTimeOffset.Now;
        StartOperation(stop => RunRestoreAsync(engine, snapshot, generation, run, stop.Requested));
    }

    private async Task RunRestoreAsync(IBackupEngine engine, AppConfig snapshot, int generation, Func<IBackupEngine, AppConfig, Action<EngineActivity>, ISupportLogSink?, CancellationToken, Task<IReadOnlyList<string>>> run, CancellationToken cancellation)
    {
        string? token = null;
        var started = RestoreStartedAt ?? DateTimeOffset.Now;
        SupportLog? supportLog = null;
        IReadOnlyList<string> restored = [];
        var stoppedEarly = false;
        string? message = null;
        Exception? failure = null;
        BackupStatus status;
        var previousError = LastError;
        try
        {
            supportLog = await StartSupportLogAsync(snapshot, "restore", started, cancellation);
            token = sessionToken;
            restored = await run(engine, snapshot, activity => platform.Post(() => Show(activity, generation)), supportLog, cancellation);
            status = BackupStatus.Complete;
        }
        catch (RestoreIncompleteException incomplete)
        {
            failure = incomplete;
            stoppedEarly = true;
            restored = incomplete.Restored;
            message = Message(incomplete, token);
            status = ErrorMessage.IsCancellation(incomplete.Cause) ? BackupStatus.Cancelled : BackupStatus.Incomplete;
        }
        catch (Exception error)
        {
            failure = error;
            message = Message(error, token);
            status = ErrorMessage.IsCancellation(error) ? BackupStatus.Cancelled : BackupStatus.Failed;
        }

        var finished = DateTimeOffset.Now;
        if (supportLog is not null)
        {
            var record = new RunRecord { StartedAt = started, FinishedAt = finished, Status = status, Message = message };
            await FinishSupportLogAsync(supportLog, snapshot, record, previousError);
        }

        if (failure is not null && generation == sessionGeneration && MayHaveEndedTheSession(failure))
        {
            await RefreshAccountAsync(token);
        }

        if (generation == sessionGeneration)
        {
            RestoreStoppedEarly = stoppedEarly;
            RestoredFolders = restored;
            var staleRejection = SessionReplaced(token) && failure is not null && (ErrorMessage.SignsOut(failure) || MayHaveEndedTheSession(failure));
            if (message is not null && HasSession && !staleRejection)
            {
                LastError = message;
            }

            UpdateConfig(config => config with { Runs = RunHistory.Adding(config.Runs, new RunEntry(RunKind.Restore, status, started, finished, message, supportLog?.Path, supportLog?.Code)) });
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
        var log = new SupportLog(logPath, snapshot.SupportModeIncludesPaths == true ? null : new PathRedactor(), stream, () => DateTimeOffset.Now);
        foreach (var closed in openSupportLogs.Where(entry => entry.Value.FileClosed.IsCompleted).Select(entry => entry.Key).ToArray())
        {
            openSupportLogs.Remove(closed);
        }

        openSupportLogs.Add(logPath, log);

        return log;
    }

    public async Task<string> CollectDiagnosticReportAsync(CancellationToken cancellation = default)
    {
        if (platform.Diagnostics is not { } diagnostics) return string.Empty;
        var snapshot = Config;
        var redactor = snapshot.SupportModeIncludesPaths == true ? null : new PathRedactor();
        var context = DiagnosticContextFor(snapshot, snapshot.LastRun, LastError, redactor);
        var lines = await DiagnosticReport.CollectAsync(diagnostics, context, cancellation).ConfigureAwait(false);

        return string.Join('\n', lines) + "\n";
    }

    public async Task WaitForSupportLogFileAsync(string path)
    {
        if (openSupportLogs.TryGetValue(path, out var log))
        {
            await log.FileClosed;
            if (log.FileError is { } error) throw new IOException(error.Message, error);
        }
    }

    private DiagnosticContext DiagnosticContextFor(AppConfig snapshot, RunRecord? run, string? lastError, PathRedactor? redactor) =>
        new(platform.AppVersion, [.. snapshot.Folders], snapshot.UsesDiskSnapshots, snapshot.DiskSnapshotsNoticeAcknowledgedAt, run, lastError)
        {
            PathRedactor = redactor,
        };

    private Task FinishSupportLogAsync(SupportLog log, AppConfig snapshot, RunRecord? run, string? previousError)
    {
        if (platform.Diagnostics is not { } diagnostics) return log.DisposeAsync().AsTask();
        var lastError = run is { Status: BackupStatus.Failed or BackupStatus.Incomplete or BackupStatus.Cancelled } ? run.Message ?? previousError : previousError;
        var context = DiagnosticContextFor(snapshot, run, lastError, log.Redactor);
        finishingSupportLogs.RemoveAll(task => task.IsCompleted);
        finishingSupportLogs.Add(FinishInBackgroundAsync(log, diagnostics, context));
        return Task.CompletedTask;
    }

    private async Task FinishInBackgroundAsync(SupportLog log, IDiagnosticReport diagnostics, DiagnosticContext context)
    {
        try
        {
            await using (log.ConfigureAwait(false))
            {
                var lines = await DiagnosticReport.CollectAsync(diagnostics, context, CancellationToken.None).ConfigureAwait(false);
                log.AddDiagnostics(lines);
            }
        }
        catch (Exception error)
        {
            ReportUnhandledError(error, "support log");
        }
    }

    public async Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(Snapshot snapshot, string path, CancellationToken cancellation)
    {
        if (engine is null) throw new PlainMessageException(missingHelperText ?? SetupIncomplete);
        var token = sessionToken;
        try
        {
            return await engine.ListDirectoryAsync(Config, snapshot.Id, path, cancellation);
        }
        catch (Exception error) when (!cancellation.IsCancellationRequested && ErrorMessage.SignsOut(error))
        {
            ExpireSession(token);
            throw;
        }
    }

    public string Describe(Exception error) => ErrorMessage.Text(error, Config.ServerDisplayName) ?? error.Message;

    public async Task RefreshSnapshotsAsync(CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        if (Config.RepositoryId is null) return;
        if (engine is null)
        {
            SnapshotsLoad = SnapshotsLoad.Failed;
            SnapshotsError = missingHelperText ?? SetupIncomplete;
            return;
        }

        var generation = sessionGeneration;
        var token = sessionToken;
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
            result = await engine.SnapshotsAsync(Config, cancellation);
            cancellation.ThrowIfCancellationRequested();
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            if (generation == sessionGeneration)
            {
                snapshotsPending.Remove(request);
                SettleSnapshots();
            }

            throw;
        }
        catch (Exception error)
        {
            if (generation != sessionGeneration) return;
            if (MayHaveEndedTheSession(error))
            {
                await RefreshAccountAsync(token);
                if (generation != sessionGeneration) return;
            }

            snapshotsPending.Remove(request);
            var text = request > snapshotsShown && !SessionReplaced(token) && !ErrorMessage.IsCancellation(error) ? Message(error, token) : null;
            if (text is not null)
            {
                snapshotsShown = request;
                snapshotsSettled = SnapshotsLoad.Failed;
                SnapshotsError = text;
                if (snapshotsShown == request && HasSession)
                {
                    LastError = text;
                }
            }

            SettleSnapshots();
            if (text is not null)
            {
                StorageRefresh = RefreshStorageAsync();
            }

            return;
        }

        if (generation != sessionGeneration) return;
        snapshotsPending.Remove(request);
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
            StorageRefresh = RefreshStorageAsync();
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
        var snapshot = Config;
        var generation = sessionGeneration;
        Activity = ActivityPhase.ChangingRecoveryKey;
        string? token = null;
        var change = Task.Run(() =>
        {
            token = Volatile.Read(ref sessionToken);
            return engine.ChangeMasterKeyAsync(newKey, snapshot);
        });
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
        catch (Exception error)
        {
            FinishOperation();
            return new KeyChange.Failed(error switch
            {
                KeyRotationException { Error: KeyRotationError.CurrentKeyNotFound } => Text.ErrorKeyNotFoundInBackup,
                KeyRotationException { Error: KeyRotationError.NewKeyRejected } => Text.ErrorKeyNotAccepted,
                KeyRotationException { Error: KeyRotationError.PasswordFileFailed } => Text.ErrorKeyPrepareFailed,
                KeyRotationException { Error: KeyRotationError.RecoveryPending } => Text.ErrorKeyChangeRecoveryPending,
                KeyRotationException => Text.ErrorKeyEarlierChange,
                _ => Message(error, token) ?? Text.ErrorKeyChangeCancelled,
            });
        }
    }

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

    public void StartBackupDeletion()
    {
        if (backupDeletion is not null || IsResetting || Config.RepositoryId is not { } repositoryId) return;
        var linux = platform.Desktop.ConnectionType == DesktopPlatform.Linux.ConnectionType;
        if (linux && SessionExpired)
        {
            if (BackupDeletion is BackupDeletionState.Idle)
            {
                BackupDeletion = new BackupDeletionState.Failed(Text.ErrorDeleteSessionExpired);
            }

            return;
        }

        var repositoryGone = linux && BackupDeletion is BackupDeletionState.PcStillLinked;
        var cancellation = backupDeletion = new CancellationTokenSource();
        BackupDeletion = new BackupDeletionState.Starting();
        _ = RunBackupDeletionAsync(repositoryId, cancellation, repositoryGone);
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

        await StopRunningWorkAsync(TimeSpan.Zero);
        var accessToken = sessionToken;
        try
        {
            var api = await account.ClientAsync(Config.ServerUrl, accessToken, token);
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
                    await ResetLocallyAsync(false);
                    break;
            }
        }
        catch (Exception error)
        {
            if (linux && error is YuccaApiException { StatusCode: 401 }) ExpireSession(accessToken);
            backupDeletion = null;
            BackupDeletion = error switch
            {
                OperationCanceledException => new BackupDeletionState.Idle(),
                BackupDeletionException { Error: BackupDeletionError.ConnectionNotDeleted or BackupDeletionError.ConnectionUnreachable } deletion => new BackupDeletionState.PcStillLinked([], deletion.Detail),
                BackupDeletionException => new BackupDeletionState.Failed(error.Message),
                YuccaApiException { StatusCode: 401 } when linux && (repositoryGone || BackupDeletion is BackupDeletionState.RemovingThisPc) => new BackupDeletionState.PcStillLinked([], Text.ErrorDeleteConnectionSessionExpired),
                YuccaApiException { StatusCode: 401 } => new BackupDeletionState.Failed(Text.ErrorDeleteSessionExpired),
                _ => Message(error, accessToken) is { } text ? new BackupDeletionState.Failed(text) : new BackupDeletionState.Idle(),
            };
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

    private static async Task SettledAsync(Task work, TimeSpan limit, CancellationToken cancellation)
    {
        try
        {
            await work.WaitAsync(limit, cancellation);
        }
        catch (Exception error) when (error is not OperationCanceledException || !cancellation.IsCancellationRequested)
        {
        }
    }

    private async Task StopRunningWorkAsync(TimeSpan grace, bool bounded = false)
    {
        loginGeneration++;
        onboardingGeneration++;
        login?.Cancel();
        login = null;
        unlocks?.Cancel();
        unlocks = null;
        startupRotation?.Cancel();
        startupRotation = null;
        var stopping = operationTask ?? Task.CompletedTask;
        var running = Task.WhenAll(unlocksSettled, startupRotationSettled, secretWrites);
        var stop = operation;
        stop?.Stop(grace);
        await SettledAsync(stopping, bounded && stop is not null ? grace + stopGraces.Settle : Timeout.InfiniteTimeSpan, CancellationToken.None);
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
        await StopRunningWorkAsync(TimeSpan.Zero);
        await ForgetRetryAsync();
        await Task.WhenAll(finishingSupportLogs);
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
        RecomputeNextRun();
        ResetAnnouncements();
    }

    private void StartOperation(Func<OperationStop, Task> run)
    {
        var stop = operation = new OperationStop();
        var start = new Task<Task>(() => run(stop));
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
        OnPropertyChanged(nameof(NextBackupText));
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
        if (Config.RepositoryId is not { } repositoryId) return;
        Report("Updated repository", new() { ["repositoryId"] = repositoryId, ["pathCount"] = Config.Folders.Count });
    }
}
