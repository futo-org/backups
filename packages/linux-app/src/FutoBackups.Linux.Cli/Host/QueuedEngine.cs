using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class QueuedEngine(IBackupEngine engine, IReadOnlySet<string>? knownIds = null) : IBackupEngine
{
    private readonly RunQueue claims = new();

    public Task Idle => claims.Idle;
    public bool IsRunning => !Idle.IsCompleted || engine.IsRunning;
    public string MasterKey() => knownIds is { Count: > 0 } ? engine.StoredMasterKey() ?? throw new InvalidDataException() : engine.MasterKey();
    public string? StoredMasterKey() => engine.StoredMasterKey();
    public void ImportMasterKey(string input)
    {
        if (knownIds is not { Count: > 0 }) engine.ImportMasterKey(input);
        else if (engine.StoredMasterKey() is not { } key || !RepositoryKeys.Matches(input, key)) throw new InvalidDataException();
    }

    public Task<RepositorySetup> SetUpRepositoryAsync(AppConfig config, bool offeringExisting, CancellationToken cancellation = default) =>
        claims.RunAsync(async () =>
        {
            var result = await engine.SetUpRepositoryAsync(config, offeringExisting, cancellation);
            return result is RepositorySetup.ChooseExisting choose
                ? choose with { Repositories = Available(choose.Repositories) } : result;
        }, cancellation);

    public Task<RunRecord> BackupAsync(AppConfig config, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        BackupAsync(config, onActivity, support, null, cancellation);

    public Task<RunRecord> BackupAsync(AppConfig config, Action<EngineActivity> onActivity, ISupportLogSink? support, Func<bool>? isInterrupted, CancellationToken cancellation) =>
        claims.RunAsync(() => engine.BackupAsync(config, onActivity, support, isInterrupted, cancellation), cancellation);

    public Task<IReadOnlyList<Snapshot>> SnapshotsAsync(AppConfig config, CancellationToken cancellation = default) =>
        engine.SnapshotsAsync(config, cancellation);

    public Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(AppConfig config, string snapshotId, string path, CancellationToken cancellation = default) =>
        engine.ListDirectoryAsync(config, snapshotId, path, cancellation);

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<RestoreItem> items, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        claims.RunAsync(() => engine.RestoreAsync(config, snapshotId, items, onActivity, support, cancellation), cancellation);

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<SnapshotEntry> selection, string target, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        claims.RunAsync(() => engine.RestoreAsync(config, snapshotId, selection, target, onActivity, support, cancellation), cancellation);

    private IReadOnlyList<RemoteRepository> Available(IReadOnlyList<RemoteRepository> repositories) =>
        knownIds is null ? repositories : repositories.Where(repo => !knownIds.Contains(repo.Id)).ToArray();

    public async Task<IReadOnlyList<RemoteRepository>> RepositoriesOfThisTypeAsync(AppConfig config, CancellationToken cancellation = default) =>
        Available(await engine.RepositoriesOfThisTypeAsync(config, cancellation));

    public Task<IReadOnlyList<RemoteRepository>> OtherRepositoriesAsync(AppConfig config, CancellationToken cancellation = default) =>
        engine.OtherRepositoriesAsync(config, cancellation);

    public Task<ExistingBackupUnlock> UnlockExistingRepositoryAsync(string repositoryId, string key, bool isStored, AppConfig config, CancellationToken cancellation = default) =>
        claims.RunAsync(() =>
        {
            if (knownIds is { Count: > 0 } && (!isStored || knownIds.Contains(repositoryId) ||
                engine.StoredMasterKey() is not { } stored || !RepositoryKeys.Matches(key, stored)))
            {
                return Task.FromResult(ExistingBackupUnlock.WrongKey);
            }

            return engine.UnlockExistingRepositoryAsync(repositoryId, key, isStored, config, cancellation);
        }, cancellation);

    public Task CheckKeyAsync(string key, IReadOnlyList<string> repositoryIds, AppConfig config, Action<string, StoredKeyCheck> onCheck, CancellationToken cancellation = default) =>
        claims.RunAsync(async () =>
        {
            await engine.CheckKeyAsync(key, repositoryIds, config, onCheck, cancellation);
            return true;
        }, cancellation);

    public Task<KeyRotationOutcome> ChangeMasterKeyAsync(string input, AppConfig config, CancellationToken cancellation = default) =>
        throw new NotSupportedException();

    public Task<bool> FinishPendingKeyRotationAsync(AppConfig config, CancellationToken cancellation = default) =>
        claims.RunAsync(() => engine.FinishPendingKeyRotationAsync(config, cancellation), cancellation);

    public Task<long?> RepositorySizeAsync(AppConfig config, CancellationToken cancellation = default) =>
        engine.RepositorySizeAsync(config, cancellation);

    public Task UpdateThrottleAsync(Throttle throttle) => engine.UpdateThrottleAsync(throttle);

    public Task ReportScheduleAsync(AppConfig config, TimeZoneInfo zone, CancellationToken cancellation = default) =>
        engine.ReportScheduleAsync(config, zone, cancellation);

    public Task<SpeedTestResult> TestSpeedAsync(AppConfig config, SpeedTestTrigger trigger, Action<SpeedTestEvent> onEvent, CancellationToken cancellation = default) =>
        IsRunning ? throw new EngineException(EngineError.Busy) : engine.TestSpeedAsync(config, trigger, onEvent, cancellation);

    public Task<byte[]> DrawSpeedTestAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation = default) =>
        engine.DrawSpeedTestAsync(result, theme, cancellation);
}
