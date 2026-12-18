using System.Text.Json;
using System.Text.Json.Serialization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Engine;

public sealed record RotatingRepository(BackupDestination Destination, string RepositoryId, string OldKeyId, string? EarlierMasterKey = null)
{
    [JsonIgnore] public bool IsFromEarlierChange => EarlierMasterKey is not null;
}

public sealed record PendingKeyRotation(
    string RepositoryId,
    string OldKeyId,
    string PreviousMasterKey,
    string NewMasterKey,
    bool Staged = false,
    BackupDestination Destination = BackupDestination.Futo,
    IReadOnlyList<RotatingRepository>? Others = null,
    string? EarlierMasterKey = null)
{
    [JsonIgnore] public IReadOnlyList<RotatingRepository> Repositories => [new(Destination, RepositoryId, OldKeyId, EarlierMasterKey), .. Others ?? []];

    public static PendingKeyRotation Staging(IReadOnlyList<RotatingRepository> repositories, string previousMasterKey, string newMasterKey) =>
        new(repositories[0].RepositoryId, repositories[0].OldKeyId, previousMasterKey, newMasterKey, true, repositories[0].Destination, repositories.Count > 1 ? [.. repositories.Skip(1)] : null, repositories[0].EarlierMasterKey);

    public PendingKeyRotation Leaving(IReadOnlyList<RotatingRepository> repositories) => Staging(repositories, PreviousMasterKey, NewMasterKey) with { Staged = Staged };

    public IReadOnlyList<RotatingRepository> CarriedIntoNextChange() =>
        [.. Repositories.Select(repository => repository.IsFromEarlierChange ? repository : repository with { EarlierMasterKey = NewMasterKey })];
}

public sealed class DestinationFailedException(BackupDestination destination, Exception cause) : Exception(cause.Message, cause)
{
    public BackupDestination Destination { get; } = destination;
}

public enum KeyRotationError
{
    CurrentKeyNotFound,
    NewKeyRejected,
    PasswordFileFailed,
    PendingRotationUnreadable,
    RecoveryPending,
}

public sealed class KeyRotationException(KeyRotationError error) : PlainMessageException(error switch
{
    KeyRotationError.NewKeyRejected => Text.ErrorRotationNewKeyRejected,
    KeyRotationError.PasswordFileFailed => Text.ErrorRotationPasswordFileFailed,
    KeyRotationError.RecoveryPending => Text.ErrorKeyChangeRecoveryPending,
    _ => Text.ErrorRotationKeyUnreadable,
})
{
    public KeyRotationError Error { get; } = error;
}

public enum KeyRotationOutcome
{
    Complete,
    OldKeyRemovalPending,
}

public sealed partial class BackupEngine
{
    internal const string PasswordDirectoryPrefix = "futo-backups-key-";

    public string TemporaryDirectory { get; init; } = Path.GetTempPath();

    public async Task<KeyRotationOutcome> ChangeMasterKeyAsync(string input, AppConfig config, CancellationToken cancellation = default)
    {
        var newMasterKey = RepositoryKeys.NormalizedMasterKey(input) ?? throw new InvalidMasterKeyException();
        var views = RotatingDestinations(config).Select(destination => ViewFor(config, destination)!).Select(view => RotationView.Of(view, StorageToken(view))).ToList();
        RequireMasterKey();
        using var claim = Claim();
        var (api, futoConfig, futoRepositoryId) = await RotationReportingAsync(config, views, cancellation);
        RemoveStalePasswordDirectories();
        var stage = "resume";
        var addedKeyUnverified = false;
        BackupDestination? failing = null;
        var oldSessions = new List<(RotationView View, Session Session)>();
        var newSessions = new List<(RotationView View, Session Session)>();
        try
        {
            await CompletePendingKeyRotationAsync(config, cancellation);
            var oldMasterKey = RequireMasterKey();
            if (oldMasterKey == newMasterKey) return KeyRotationOutcome.Complete;
            var earlier = LoadPendingKeyRotation()?.CarriedIntoNextChange() ?? [];
            var rotating = new List<RotatingRepository>();
            stage = "list";
            foreach (var view in views)
            {
                failing = view.Destination;
                var oldSession = await StartSessionAsync(view.Config, view.RepositoryId, oldMasterKey, view.Token, cancellation);
                oldSessions.Add((view, oldSession));
                rotating.Add(new RotatingRepository(view.Destination, view.RepositoryId, await CurrentKeyIdAsync(oldSession.Context, cancellation)));
            }

            failing = null;
            stage = "stage";
            var staged = PendingKeyRotation.Staging([.. rotating, .. earlier], oldMasterKey, newMasterKey);
            Save(staged);
            addedKeyUnverified = true;
            stage = "add";
            foreach (var (view, oldSession) in oldSessions)
            {
                failing = view.Destination;
                await AddKeyAsync(oldSession.Context, RepositoryKeys.Password(newMasterKey, view.RepositoryId), cancellation);
            }

            await DisposeAllAsync(oldSessions);
            oldSessions.Clear();
            stage = "verify";
            foreach (var view in views)
            {
                failing = view.Destination;
                var newSession = await StartSessionAsync(view.Config, view.RepositoryId, newMasterKey, view.Token, cancellation);
                newSessions.Add((view, newSession));
                await VerifyOpensAsync(newSession.Context, cancellation);
            }

            failing = null;
            stage = "store";
            Commit(staged);
            addedKeyUnverified = false;
            stage = "remove";
            Exception? removalError = null;
            foreach (var (view, session) in newSessions)
            {
                try
                {
                    await RemoveKeyAsync(rotating.First(repository => repository.Destination == view.Destination).OldKeyId, session.Context, cancellation);
                }
                catch (Exception error)
                {
                    removalError ??= error;
                }
            }

            if (removalError is null)
            {
                Keep(staged with { Staged = false }, earlier);
            }

            if (futoConfig is not null)
            {
                var data = new Dictionary<string, object?> { ["repositoryId"] = futoRepositoryId, ["oldKeyRemoved"] = removalError is null };
                if (removalError is not null)
                {
                    data["error"] = KeyRotationErrorCode(removalError);
                }

                Report(api, futoConfig, "Changed recovery key", data);
            }

            return removalError is null ? KeyRotationOutcome.Complete : KeyRotationOutcome.OldKeyRemovalPending;
        }
        catch (Exception error)
        {
            if (futoConfig is not null)
            {
                Report(api, futoConfig, "Changed recovery key", new() { ["repositoryId"] = futoRepositoryId, ["stage"] = stage, ["error"] = KeyRotationErrorCode(error) });
            }

            await DisposeAllAsync(oldSessions);
            oldSessions.Clear();
            await DisposeAllAsync(newSessions);
            newSessions.Clear();
            if (addedKeyUnverified)
            {
                try
                {
                    await CompletePendingKeyRotationAsync(config, cancellation);
                }
                catch (Exception) when (Environment.Platform.ConnectionType == DesktopPlatform.Linux.ConnectionType)
                {
                    throw new KeyRotationException(KeyRotationError.RecoveryPending);
                }
                catch (Exception)
                {
                }
            }

            if (views.Count > 1 && failing is { } destination && error is not OperationCanceledException) throw new DestinationFailedException(destination, error);
            throw;
        }
        finally
        {
            await DisposeAllAsync(oldSessions);
            await DisposeAllAsync(newSessions);
        }
    }

    private static async Task DisposeAllAsync(List<(RotationView View, Session Session)> sessions)
    {
        foreach (var (_, session) in sessions)
        {
            await session.DisposeAsync();
        }
    }

    private sealed record RotationView(BackupDestination Destination, AppConfig Config, string RepositoryId, string? Token)
    {
        public static RotationView Of(AppConfig config, string? token) =>
            new(config.Target, config, config.RepositoryId ?? throw new EngineException(EngineError.NoRepository), token);
    }

    private static IReadOnlyList<BackupDestination> RotatingDestinations(AppConfig config)
    {
        IReadOnlyList<BackupDestination> destinations = config.Target == BackupDestination.Futo ? config.DestinationsWithRepositories : [config.Target];
        return destinations.Count > 0 ? destinations : throw new EngineException(EngineError.NoRepository);
    }

    private async Task<(IYuccaRepositoryApi? Api, AppConfig? Config, string? RepositoryId)> RotationReportingAsync(AppConfig config, IEnumerable<RotationView> views, CancellationToken cancellation)
    {
        if (views.FirstOrDefault(view => view.Destination == BackupDestination.Futo) is not { } futo) return (null, null, null);
        return (await ReportingApiAsync(futo.Config, futo.Token, cancellation), futo.Config, futo.RepositoryId);
    }

    public async Task<bool> FinishPendingKeyRotationAsync(AppConfig config, CancellationToken cancellation = default)
    {
        using var claim = Claim();
        RemoveStalePasswordDirectories();
        if (LoadPendingKeyRotation() is not { } pending) return false;
        var futo = pending.Repositories.FirstOrDefault(repository => repository.Destination == BackupDestination.Futo);
        var futoConfig = futo is null ? null : config.For(BackupDestination.Futo);
        var api = futoConfig is null ? null : await ReportingApiAsync(futoConfig, Environment.Secrets.Get(SecretKey.AccessToken), cancellation);
        try
        {
            var completed = await CompletePendingKeyRotationAsync(config, cancellation, resumeStaged: Environment.Platform.ConnectionType == DesktopPlatform.Linux.ConnectionType);
            if (!completed) return false;
        }
        catch (Exception error)
        {
            if (futoConfig is not null)
            {
                Report(api, futoConfig, "Finished recovery key change", new() { ["repositoryId"] = futo!.RepositoryId, ["error"] = KeyRotationErrorCode(error) });
            }

            throw;
        }

        if (futoConfig is not null)
        {
            Report(api, futoConfig, "Finished recovery key change", new() { ["repositoryId"] = futo!.RepositoryId });
        }

        return true;
    }

    public bool HasPendingKeyRotation => Environment.Secrets.Get(SecretKey.PendingKeyRotation) is not null;

    private async Task<bool> CompletePendingKeyRotationAsync(AppConfig config, CancellationToken cancellation, bool resumeStaged = false)
    {
        if (LoadPendingKeyRotation() is not { } pending) return false;
        var stored = Environment.Secrets.Get(SecretKey.MasterKey);
        var superseded = stored is not null && stored != pending.PreviousMasterKey && stored != pending.NewMasterKey;
        var views = pending.Repositories.Select(repository => (Repository: repository, Config: ViewFor(config, repository.Destination))).ToList();
        var reachable = views.Where(view => view.Config?.RepositoryId == view.Repository.RepositoryId).ToList();
        var waiting = views.Where(view => view.Config?.RepositoryId != view.Repository.RepositoryId && config.Remembers(view.Repository.RepositoryId)).Select(view => view.Repository).ToList();
        var rotated = views.Where(view => !view.Repository.IsFromEarlierChange).ToList();
        if (superseded || (reachable.Count == 0 && waiting.Count == 0))
        {
            Environment.Secrets.Delete(SecretKey.PendingKeyRotation);
            return false;
        }

        if (pending.Staged && rotated.Any(view => !reachable.Contains(view)))
        {
            KeepEarlierRemovals(pending);
            return false;
        }

        if (reachable.Count == 0)
        {
            Save(pending.Leaving(waiting));
            return false;
        }

        if (pending.Staged && stored != pending.NewMasterKey)
        {
            if (!resumeStaged)
            {
                Exception? rollBackError = null;
                foreach (var (repository, view) in rotated)
                {
                    try
                    {
                        await RollBackStagedRotationAsync(view!, repository, pending, cancellation);
                    }
                    catch (Exception error) when (error is not OperationCanceledException)
                    {
                        rollBackError ??= error;
                    }
                }

                if (rollBackError is not null) throw rollBackError;
                KeepEarlierRemovals(pending);
                return false;
            }

            foreach (var (repository, view) in rotated)
            {
                await ResumeStagedRotationAsync(view!, repository, pending, cancellation);
            }

            Commit(pending);
            pending = pending with { Staged = false };
            stored = pending.NewMasterKey;
        }

        if (stored != pending.NewMasterKey)
        {
            Environment.Secrets.Set(SecretKey.MasterKey, pending.NewMasterKey);
        }

        foreach (var (repository, view) in reachable)
        {
            if (!await RemoveOldKeyAsync(view!, repository, pending.NewMasterKey, cancellation))
            {
                waiting.Add(repository);
            }
        }

        Keep(pending, waiting);
        return true;
    }

    private async Task<bool> RemoveOldKeyAsync(AppConfig view, RotatingRepository repository, string currentMasterKey, CancellationToken cancellation)
    {
        IEnumerable<string> masterKeys = repository.EarlierMasterKey is { } earlier ? [currentMasterKey, earlier] : [currentMasterKey];
        foreach (var masterKey in masterKeys)
        {
            await using var session = await StartSessionAsync(view, repository.RepositoryId, masterKey, StorageToken(view), cancellation);
            try
            {
                await RemoveKeyAsync(repository.OldKeyId, session.Context, cancellation);
                return true;
            }
            catch (EngineException error) when (repository.IsFromEarlierChange && error.ResticCode == ResticExitCode.WrongPassword)
            {
            }
        }

        return false;
    }

    private void KeepEarlierRemovals(PendingKeyRotation pending)
    {
        var stored = Environment.Secrets.Get(SecretKey.MasterKey);
        var earlier = pending.Repositories.Where(repository => repository.IsFromEarlierChange).ToList();
        if (stored is null || earlier.Count == 0)
        {
            Environment.Secrets.Delete(SecretKey.PendingKeyRotation);
            return;
        }

        Save(PendingKeyRotation.Staging(earlier, stored, stored) with { Staged = false });
    }

    private void Keep(PendingKeyRotation pending, IReadOnlyList<RotatingRepository> remaining)
    {
        if (remaining.Count == 0)
        {
            Environment.Secrets.Delete(SecretKey.PendingKeyRotation);
            return;
        }

        Save(pending.Leaving(remaining));
    }

    public async Task<ExistingBackupUnlock> AdoptCurrentKeyAsync(string earlierKey, AppConfig config, CancellationToken cancellation = default)
    {
        var earlier = RepositoryKeys.NormalizedMasterKey(earlierKey) ?? throw new InvalidMasterKeyException();
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        var token = StorageToken(config);
        var current = RequireMasterKey();
        using var claim = Claim();
        RemoveStalePasswordDirectories();
        string earlierKeyId;
        await using (var earlierSession = await StartSessionAsync(config, repositoryId, earlier, token, cancellation))
        {
            var listed = await Restic.RunAsync(ResticCommand.KeyList(earlierSession.Context), null, cancellation);
            if (listed.ExitCode == ResticExitCode.WrongPassword) return ExistingBackupUnlock.WrongKey;
            RequireSuccess(listed);
            if (earlier == current) return ExistingBackupUnlock.Unlocked;
            earlierKeyId = ResticOutput.ParseKeys(listed.Stdout).FirstOrDefault(key => key.Current)?.Id ?? throw new KeyRotationException(KeyRotationError.CurrentKeyNotFound);
            await AddKeyAsync(earlierSession.Context, RepositoryKeys.Password(current, repositoryId), cancellation);
        }

        await using var currentSession = await StartSessionAsync(config, repositoryId, current, token, cancellation);
        await VerifyOpensAsync(currentSession.Context, cancellation);
        try
        {
            await RemoveKeyAsync(earlierKeyId, currentSession.Context, cancellation);
        }
        catch (Exception error) when (error is not OperationCanceledException && !HasPendingKeyRotation)
        {
            Save(new PendingKeyRotation(repositoryId, earlierKeyId, earlier, current, Destination: config.Target));
        }

        return ExistingBackupUnlock.Unlocked;
    }

    private static AppConfig? ViewFor(AppConfig config, BackupDestination destination)
    {
        if (config.Target != destination && config.Target != BackupDestination.Futo) return null;
        var view = config.For(destination);
        return destination == BackupDestination.Futo ? view.ResumingFuto() : view;
    }

    private async Task RollBackStagedRotationAsync(AppConfig view, RotatingRepository repository, PendingKeyRotation pending, CancellationToken cancellation)
    {
        var token = StorageToken(view);
        string? addedKeyId;
        await using (var newSession = await StartSessionAsync(view, repository.RepositoryId, pending.NewMasterKey, token, cancellation))
        {
            var listed = await Restic.RunAsync(ResticCommand.KeyList(newSession.Context), null, cancellation);
            if (listed.ExitCode != ResticExitCode.WrongPassword)
            {
                RequireSuccess(listed);
            }

            addedKeyId = listed.ExitCode == ResticExitCode.WrongPassword ? null : ResticOutput.ParseKeys(listed.Stdout).FirstOrDefault(key => key.Current)?.Id;
        }

        if (addedKeyId is not null && addedKeyId != repository.OldKeyId)
        {
            await using var oldSession = await StartSessionAsync(view, repository.RepositoryId, pending.PreviousMasterKey, token, cancellation);
            await RemoveKeyAsync(addedKeyId, oldSession.Context, cancellation);
        }
    }

    private async Task ResumeStagedRotationAsync(AppConfig view, RotatingRepository repository, PendingKeyRotation pending, CancellationToken cancellation)
    {
        var token = StorageToken(view);
        await using var newSession = await StartSessionAsync(view, repository.RepositoryId, pending.NewMasterKey, token, cancellation);
        try
        {
            await VerifyOpensAsync(newSession.Context, cancellation);
        }
        catch (KeyRotationException error) when (error.Error == KeyRotationError.NewKeyRejected)
        {
            await using (var oldSession = await StartSessionAsync(view, repository.RepositoryId, pending.PreviousMasterKey, token, cancellation))
            {
                await AddKeyAsync(oldSession.Context, RepositoryKeys.Password(pending.NewMasterKey, repository.RepositoryId), cancellation);
            }

            await VerifyOpensAsync(newSession.Context, cancellation);
        }
    }

    private PendingKeyRotation? LoadPendingKeyRotation()
    {
        if (Environment.Secrets.Get(SecretKey.PendingKeyRotation) is not { } stored) return null;
        try
        {
            return JsonSerializer.Deserialize(stored, CompactJsonContext.Default.PendingKeyRotation) ?? throw new KeyRotationException(KeyRotationError.PendingRotationUnreadable);
        }
        catch (JsonException)
        {
            throw new KeyRotationException(KeyRotationError.PendingRotationUnreadable);
        }
    }

    private void Save(PendingKeyRotation pending) => Environment.Secrets.Set(SecretKey.PendingKeyRotation, JsonSerializer.Serialize(pending, CompactJsonContext.Default.PendingKeyRotation));

    private void Commit(PendingKeyRotation staged)
    {
        var committed = staged with { Staged = false };
        Save(committed);
        try
        {
            Environment.Secrets.Set(SecretKey.MasterKey, committed.NewMasterKey);
        }
        catch
        {
            Save(staged);
            throw;
        }
    }

    private async Task<string> CurrentKeyIdAsync(ResticContext context, CancellationToken cancellation)
    {
        var keys = await ListKeysAsync(context, cancellation);
        return keys.FirstOrDefault(key => key.Current)?.Id ?? throw new KeyRotationException(KeyRotationError.CurrentKeyNotFound);
    }

    private async Task<IReadOnlyList<ResticKey>> ListKeysAsync(ResticContext context, CancellationToken cancellation)
    {
        var output = await RunCheckedAsync(ResticCommand.KeyList(context), cancellation);
        return ResticOutput.ParseKeys(output.Stdout);
    }

    private async Task RemoveKeyAsync(string id, ResticContext context, CancellationToken cancellation)
    {
        var keys = await ListKeysAsync(context, cancellation);
        if (!keys.Any(key => key.Id == id)) return;
        await RunCheckedAsync(ResticCommand.KeyRemove(context, id), cancellation);
    }

    private async Task VerifyOpensAsync(ResticContext context, CancellationToken cancellation)
    {
        var result = await Restic.RunAsync(ResticCommand.CatConfig(context), null, cancellation);
        if (result.ExitCode == ResticExitCode.WrongPassword) throw new KeyRotationException(KeyRotationError.NewKeyRejected);
        RequireSuccess(result);
    }

    private static void CreateOwnerOnlyDirectory(string path)
    {
        // Windows keeps the temporary folder inside the user's own profile; on Unix it is usually the shared /tmp.
        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(path);
            return;
        }

        Directory.CreateDirectory(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    private async Task AddKeyAsync(ResticContext context, string password, CancellationToken cancellation)
    {
        var directory = Path.Combine(TemporaryDirectory, PasswordDirectoryPrefix + Guid.NewGuid());
        try
        {
            CreateOwnerOnlyDirectory(directory);
            var file = Path.Combine(directory, "password");
            using (var stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream))
            {
                await writer.WriteAsync(password);
            }

            await RunCheckedAsync(ResticCommand.KeyAdd(context, file), cancellation);
        }
        catch (IOException)
        {
            throw new KeyRotationException(KeyRotationError.PasswordFileFailed);
        }
        finally
        {
            try
            {
                Directory.Delete(directory, true);
            }
            catch (IOException)
            {
            }
        }
    }

    private void RemoveStalePasswordDirectories()
    {
        try
        {
            foreach (var directory in Directory.EnumerateDirectories(TemporaryDirectory, PasswordDirectoryPrefix + "*"))
            {
                Directory.Delete(directory, true);
            }
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }

    private async Task<ResticResult> RunCheckedAsync(ResticInvocation invocation, CancellationToken cancellation)
    {
        var result = await Restic.RunAsync(invocation, null, cancellation);
        RequireSuccess(result);
        return result;
    }

    private static void RequireSuccess(ResticResult result)
    {
        if (result.ExitCode != ResticExitCode.Success)
        {
            throw new EngineException(EngineError.Restic, ResticCommand.FailureMessage(result), result.ExitCode);
        }
    }

    private static string KeyRotationErrorCode(Exception error) => error switch
    {
        EngineException { Error: EngineError.Restic } engine => $"restic exit {engine.ResticCode}",
        OperationCanceledException => "cancelled",
        EngineException or KeyRotationException or InvalidMasterKeyException => error.GetType().Name + ": " + error.Message,
        _ => error.GetType().Name,
    };
}
