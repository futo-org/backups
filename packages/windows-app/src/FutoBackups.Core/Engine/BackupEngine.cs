using System.Diagnostics;
using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Restic;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Engine;

public sealed partial class BackupEngine : IBackupEngine
{
    public const int S3DefaultConnections = 5;

    internal sealed record Session(IResticProxyHandle? Proxy, ResticContext Context, IDisposable NetworkWatch) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            NetworkWatch.Dispose();
            if (Proxy is not null)
            {
                await Proxy.DisposeAsync();
            }
        }
    }

    private sealed class Unwatched : IDisposable
    {
        public void Dispose()
        {
        }
    }

    private readonly Outbox outbox;
    private readonly Dictionary<Uri, ServerInfo> serverCache = [];
    private readonly Lock gate = new();
    private bool running;
    private ISupportLogSink? support;
    private bool? futoRestic;
    private IResticProxyHandle? liveProxy;
    private int liveShares = 1;
    private Task scheduleReports = Task.CompletedTask;
    private ReportedSchedule? reportedSchedule;
    private ReportedSchedule? latestSchedule;

    private sealed record ReportedSchedule(Uri ServerUrl, string Token, string RepositoryId, ScheduleReport Report);

    public BackupEngine(EngineEnvironment environment)
    {
        Environment = environment;
        outbox = new Outbox(environment.TelemetryTimeout);
    }

    public EngineEnvironment Environment { get; }

    public bool IsRunning
    {
        get
        {
            lock (gate)
            {
                return running;
            }
        }
    }

    public Task FlushOutboxAsync() => outbox.FlushAsync();

    public async Task UpdateThrottleAsync(Throttle throttle)
    {
        if (!IsRunning || liveProxy is not { } proxy) return;
        int shares;
        lock (gate)
        {
            shares = liveShares;
        }

        try
        {
            await proxy.SetThrottleAsync(throttle.SharedBy(shares));
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException or InvalidOperationException)
        {
        }
    }

    public Task ReportScheduleAsync(AppConfig config, TimeZoneInfo zone, CancellationToken cancellation = default)
    {
        if (config.Target != BackupDestination.Futo || config.RepositoryId is not { } repositoryId || Environment.Secrets.Get(SecretKey.AccessToken) is not { } token || ScheduleReport.For(config, zone) is not { } report) return Task.CompletedTask;
        lock (gate)
        {
            latestSchedule = new ReportedSchedule(config.ServerUrl, token, repositoryId, report);
            return scheduleReports = ReportLatestScheduleAfterAsync(scheduleReports, cancellation);
        }
    }

    private async Task ReportLatestScheduleAfterAsync(Task previous, CancellationToken cancellation)
    {
        await Task.WhenAny(previous);
        ReportedSchedule? latest;
        lock (gate)
        {
            latest = latestSchedule;
        }

        if (latest is null || latest == reportedSchedule) return;
        var server = await ServerInfoAsync(latest.ServerUrl, cancellation);
        await Environment.MakeApi(server.ApiRoot, latest.Token).ReportScheduleAsync(latest.RepositoryId, latest.Report, cancellation);
        lock (gate)
        {
            reportedSchedule = latest;
        }
    }

    public string MasterKey()
    {
        if (Environment.Secrets.Get(SecretKey.MasterKey) is { } stored) return stored;
        var generated = RepositoryKeys.GenerateMasterKey();
        Environment.Secrets.Set(SecretKey.MasterKey, generated);
        return generated;
    }

    public string? StoredMasterKey() => Environment.Secrets.Get(SecretKey.MasterKey);

    public void ImportMasterKey(string input) =>
        Environment.Secrets.Set(SecretKey.MasterKey, RepositoryKeys.NormalizedMasterKey(input) ?? throw new InvalidMasterKeyException());

    public async Task<RepositorySetup> SetUpRepositoryAsync(AppConfig config, bool offeringExisting, CancellationToken cancellation = default)
    {
        if (offeringExisting && config.RepositoryId is null)
        {
            var existing = await WindowsRepositoriesAsync(config, cancellation);
            if (existing.Count > 0 && StoredMasterKey() is { } masterKey) return new RepositorySetup.ChooseExisting(existing, masterKey);
            cancellation.ThrowIfCancellationRequested();
        }

        return new RepositorySetup.Ready(await EnsureRepositoryAsync(config, cancellation));
    }

    public async Task<string> EnsureRepositoryAsync(AppConfig config, CancellationToken cancellation = default)
    {
        using var claim = Claim();
        if (config.RepositoryId is { } existing) return existing;
        if (config.UsesS3) return await CreateS3RepositoryAsync(config, cancellation);
        var token = AccessToken();
        var server = await ServerInfoAsync(config.ServerUrl, cancellation);
        var api = Environment.MakeApi(server.ApiRoot, token);
        var masterKey = RequireMasterKey();
        var created = await api.CreateRepositoryAsync(config.Host, cancellation);
        await using (var session = await StartSessionAsync(config, created.Id, masterKey, token, cancellation))
        {
            var result = await Restic.RunAsync(ResticCommand.Initialize(session.Context), null, cancellation);
            if (result.ExitCode != ResticExitCode.Success)
            {
                throw new EngineException(EngineError.Restic, ResticCommand.FailureMessage(result), result.ExitCode);
            }
        }

        Report(api, config, "Created repository", new() { ["repositoryId"] = created.Id, ["backendId"] = Telemetry.FutoCloudBackendId });
        return created.Id;
    }

    private async Task<string> CreateS3RepositoryAsync(AppConfig config, CancellationToken cancellation)
    {
        var storage = S3For(config);
        var masterKey = RequireMasterKey();
        var repositoryId = Environment.NewRepositoryId();
        await using (var session = await StartSessionAsync(config, repositoryId, masterKey, null, cancellation))
        {
            var result = await Restic.RunAsync(ResticCommand.Initialize(session.Context), null, cancellation);
            if (result.ExitCode != ResticExitCode.Success)
            {
                throw new EngineException(EngineError.Restic, ResticCommand.FailureMessage(result), result.ExitCode);
            }
        }

        await storage.WriteMetadataAsync(repositoryId, config.Host, YuccaClient.ConnectionType, cancellation);
        return repositoryId;
    }

    public async Task CheckS3Async(S3Storage storage, string secretAccessKey, CancellationToken cancellation = default) =>
        await Environment.MakeS3(storage, secretAccessKey).CheckAsync(cancellation);

    public async Task DeleteS3RepositoryAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        var storage = S3For(config);
        using var claim = Claim();
        await storage.DeleteRepositoryAsync(repositoryId, cancellation);
    }

    public async Task<RemoteRepository> RenameS3RepositoryAsync(AppConfig config, string name, CancellationToken cancellation = default)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        await S3For(config).WriteMetadataAsync(repositoryId, name, YuccaClient.ConnectionType, cancellation);
        return new RemoteRepository(repositoryId, name, false, ConnectionType: YuccaClient.ConnectionType);
    }

    public IReadOnlyList<BackupDestination> Destinations(AppConfig config) =>
        config.Target == BackupDestination.Futo ? config.Destinations(Environment.Secrets.Get(SecretKey.AccessToken) is not null) : [config.Target];

    private IReadOnlyList<BackupDestination> RequireDestinations(AppConfig config)
    {
        var destinations = Destinations(config);
        if (destinations.Count > 0) return destinations;
        throw new EngineException(config.RepositoryId is null ? EngineError.NoRepository : EngineError.NotLoggedIn);
    }

    public async Task<BackupRun> BackupAsync(AppConfig config, Action<BackupDestination, EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default)
    {
        var destinations = RequireDestinations(config);
        if (config.Folders.Count == 0) throw new EngineException(EngineError.NoFolders);
        var masterKey = RequireMasterKey();
        using var claim = Claim(support);
        var folders = config.Folders.ToList();
        var excludes = config.Excludes.ToList();
        using var scanCancellation = new CancellationTokenSource();
        var cloudOnlyScan = new Lazy<Task<CloudOnlySkip?>>(() => Task.Run(() => Environment.CloudOnlyScanner.Scan(folders, excludes, scanCancellation.Token), CancellationToken.None));
        var order = config.BackupOrder;
        var sequential = order.IsSequential() && destinations.Count > 1;
        var shares = sequential ? 1 : destinations.Count;
        lock (gate)
        {
            liveShares = shares;
        }

        try
        {
            var throttle = config.Throttle.SharedBy(shares);
            async Task<RunRecord> Run(BackupDestination destination)
            {
                try
                {
                    return await BackupDestinationAsync(config.For(destination) with { Throttle = throttle }, masterKey, cloudOnlyScan, activity => onActivity(destination, activity), cancellation);
                }
                finally
                {
                    onActivity(destination, new EngineActivity.Done());
                }
            }

            if (!sequential)
            {
                return new BackupRun(await Task.WhenAll(destinations.Select(async destination => new DestinationRun(destination, await Run(destination)))));
            }

            var ordered = order.Arrange(destinations);
            foreach (var waiting in ordered.Skip(1))
            {
                onActivity(waiting, new EngineActivity.Waiting());
            }

            var runs = new List<DestinationRun>();
            foreach (var destination in ordered)
            {
                var record = cancellation.IsCancellationRequested ? SkippedByCancel() : await Run(destination);
                runs.Add(new DestinationRun(destination, record));
            }

            return new BackupRun(runs);
        }
        finally
        {
            await scanCancellation.CancelAsync();
            lock (gate)
            {
                liveShares = 1;
            }
        }
    }

    private RunRecord SkippedByCancel()
    {
        var now = Environment.Now();
        return new RunRecord { StartedAt = now, FinishedAt = now, Status = BackupStatus.Cancelled };
    }

    private async Task<RunRecord> BackupDestinationAsync(AppConfig config, string masterKey, Lazy<Task<CloudOnlySkip?>> cloudOnlyScan, Action<EngineActivity> onActivity, CancellationToken cancellation)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        var startedAt = Environment.Now();
        var stopwatch = Stopwatch.StartNew();
        onActivity(new EngineActivity.Preparing());
        var status = BackupStatus.Failed;
        string? message = null;
        string? failureDetail = null;
        Exception? caughtFailure = null;
        BackupSummary? summary = null;
        BackupWarnings? warnings = null;
        IYuccaRepositoryApi? api = null;
        var scanStarted = false;
        try
        {
            var token = StorageToken(config);
            api = await ReportingApiAsync(config, token, cancellation);
            if (api is { } madeApi)
            {
                Report(madeApi, config, "Running backup", new() { ["repositoryId"] = repositoryId });
                Measure(config, deadline => madeApi.SubmitBackupStartAsync(repositoryId, deadline));
            }

            await using var session = await StartSessionAsync(config, repositoryId, masterKey, token, cancellation);
            if (session.Proxy is { } proxy)
            {
                liveProxy = proxy;
            }

            await Restic.RunAsync(ResticCommand.Unlock(session.Context), null, cancellation);
            cancellation.ThrowIfCancellationRequested();
            _ = cloudOnlyScan.Value;
            scanStarted = true;
            var output = new BackupOutput();
            var result = await RunBackupCommandAsync(
                ResticCommand.Backup(session.Context, [.. config.Folders], [.. config.Excludes], config.Host),
                session.Proxy, config.Throttle, output, onActivity, cancellation);
            summary = output.Summary;
            if (result.ExitCode == ResticExitCode.Success)
            {
                status = BackupStatus.Complete;
            }
            else if (result.ExitCode == ResticExitCode.CouldNotReadSource)
            {
                status = BackupStatus.Warn;
                warnings = BackupWarnings.Collect(result.Stderr);
                message = warnings.Summary ?? ResticOutput.LastItemError(result.Stderr) ?? output.LastError ?? ResticCommand.FailureMessage(result);
            }
            else
            {
                status = BackupStatus.Failed;
                var detail = ResticCommand.FailureMessage(result);
                message = ErrorMessage.ResticText(detail, config.DestinationDisplayName);
                failureDetail = detail;
            }

            var pruneInterrupted = false;
            var retention = config.SnapshotRetention;
            var forget = config.IsWriteOnce ? null : ResticCommand.Forget(session.Context, config.Host, retention);
            if (status == BackupStatus.Complete && !retention.IsKeepAll && !config.IsWriteOnce && forget is null)
            {
                message = Text.ErrorKeptOldSnapshots;
                Report(api, config, "Skipped repository prune", new() { ["repositoryId"] = repositoryId, ["error"] = "invalid retention policy" });
            }

            if (status == BackupStatus.Complete && forget is not null)
            {
                onActivity(new EngineActivity.Pruning());
                Report(api, config, "Running repository prune", new() { ["repositoryId"] = repositoryId, ["retentionPolicy"] = retention.TelemetryValue });
                string? pruneError = null;
                try
                {
                    var forgot = await Restic.RunAsync(forget, null, cancellation);
                    if (forgot.ExitCode != ResticExitCode.Success)
                    {
                        pruneError = ResticCommand.FailureMessage(forgot);
                        message = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, pruneError);
                    }
                }
                catch (OperationCanceledException)
                {
                    pruneInterrupted = true;
                    pruneError = "cancelled";
                    message = Text.ErrorDeletingOldSnapshotsStopped;
                }
                catch (Exception error)
                {
                    pruneError = error.ToString();
                    message = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, error.Message);
                }

                var pruneData = new Dictionary<string, object?> { ["repositoryId"] = repositoryId };
                if (pruneError is not null)
                {
                    pruneData["error"] = pruneError;
                }

                Report(api, config, "Finished repository prune", pruneData);
            }

            if (api is not null && status is BackupStatus.Complete or BackupStatus.Warn && !pruneInterrupted)
            {
                await ReportSizeAsync(session, api, config, repositoryId, cancellation);
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            status = BackupStatus.Cancelled;
        }
        catch (Exception error)
        {
            status = BackupStatus.Failed;
            message = ErrorMessage.Text(error, config.DestinationDisplayName) ?? ConnectionFailure.Unreachable.Message(config.DestinationDisplayName);
            failureDetail = error.ToString();
            caughtFailure = error;
        }
        finally
        {
            if (!config.UsesS3)
            {
                liveProxy = null;
            }
        }

        CloudOnlySkip? cloudOnlySkipped = null;
        if (scanStarted && status is BackupStatus.Complete or BackupStatus.Warn)
        {
            if (!cloudOnlyScan.Value.IsCompleted)
            {
                onActivity(new EngineActivity.Finishing(FinishingStep.CheckingCloudOnlyFiles));
            }

            try
            {
                cloudOnlySkipped = await cloudOnlyScan.Value.WaitAsync(cancellation);
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception error)
            {
                Trace.TraceError(error.ToString());
            }
        }

        var finishedAt = Environment.Now();
        var durationMs = stopwatch.ElapsedMilliseconds;
        var endStatus = status;
        var keptWarnings = status == BackupStatus.Warn && warnings is { Total: > 0 } ? warnings : null;
        if (api is { } endApi)
        {
            Measure(config, deadline => endApi.SubmitBackupEndAsync(repositoryId, endStatus, durationMs, deadline));
            var data = new Dictionary<string, object?>
            {
                ["repositoryId"] = repositoryId,
                ["lastBackupStatus"] = endStatus.ToString().ToLowerInvariant(),
                ["durationMs"] = durationMs,
            };
            if (cloudOnlySkipped is not null)
            {
                data["cloudOnlyFiles"] = cloudOnlySkipped.Count;
                data["cloudOnlySize"] = cloudOnlySkipped.TelemetrySizeBucket;
            }

            if (keptWarnings is not null)
            {
                data["warningCount"] = keptWarnings.Total;
            }

            if (status is BackupStatus.Failed or BackupStatus.Warn && message is not null)
            {
                data["error"] = failureDetail ?? message;
            }

            Report(endApi, config, "Backup finished", data);
        }
        else if (caughtFailure is not null)
        {
            Trace.TraceError(caughtFailure.ToString());
        }

        return new RunRecord
        {
            StartedAt = startedAt,
            FinishedAt = finishedAt,
            Status = status,
            SnapshotId = summary?.SnapshotId,
            FilesNew = summary?.FilesNew,
            DataAdded = summary?.DataAdded,
            FilesProcessed = summary?.TotalFilesProcessed,
            BytesProcessed = summary?.TotalBytesProcessed,
            Message = message,
            CloudOnlySkipped = cloudOnlySkipped is { Count: > 0 } ? cloudOnlySkipped : null,
            Warnings = keptWarnings,
        };
    }

    public async Task<long?> RepositorySizeAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        await using var session = await StartSessionAsync(config, repositoryId, RequireMasterKey(), StorageToken(config), cancellation);
        var stats = await Restic.RunAsync(ResticCommand.Stats(session.Context), null, cancellation);
        return stats.ExitCode == ResticExitCode.Success ? ResticOutput.ParseStatsTotalSize(stats.Stdout) : null;
    }

    private async Task ReportSizeAsync(Session session, IYuccaRepositoryApi api, AppConfig config, string repositoryId, CancellationToken cancellation)
    {
        object? statsError = null;
        try
        {
            var stats = await Restic.RunAsync(ResticCommand.Stats(session.Context), null, cancellation);
            if (stats.ExitCode == ResticExitCode.Success)
            {
                var totalSize = ResticOutput.ParseStatsTotalSize(stats.Stdout);
                Measure(config, async deadline =>
                {
                    try
                    {
                        await api.SubmitRepositorySizeAsync(repositoryId, totalSize, deadline);
                    }
                    catch (Exception error)
                    {
                        Report(api, config, "Failed to update repository metrics", new() { ["repositoryId"] = repositoryId, ["error"] = error });
                    }
                });
            }
            else
            {
                statsError = ResticCommand.FailureMessage(stats);
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            return;
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            statsError = error;
        }

        if (statsError is not null)
        {
            Report(api, config, "Failed to read repository stats", new() { ["repositoryId"] = repositoryId, ["error"] = statsError });
        }
    }

    private async Task<ResticResult> RunBackupCommandAsync(
        ResticInvocation invocation, IResticProxyHandle? proxy, Throttle throttle, BackupOutput output, Action<EngineActivity> onActivity, CancellationToken cancellation)
    {
        var tracker = new BackingUpActivity(throttle, proxy is not null);
        using var sampling = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        var clock = Stopwatch.StartNew();
        var sampler = proxy is null ? Task.CompletedTask : Task.Run(async () =>
        {
            while (!sampling.IsCancellationRequested)
            {
                if (tracker.Sampled(proxy.UploadedBytes, clock.Elapsed.TotalSeconds) is { } activity)
                {
                    onActivity(activity);
                }

                try
                {
                    await Environment.Sleep(Environment.UploadTickInterval, sampling.Token);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
            }
        }, CancellationToken.None);
        try
        {
            return await Restic.RunAsync(invocation, line =>
            {
                var message = ResticOutput.ParseLine(line);
                if (message is ResticMessage.Status status)
                {
                    onActivity(tracker.Progressed(status.Progress, clock.Elapsed.TotalSeconds));
                }
                else
                {
                    output.Record(message);
                }
            }, cancellation);
        }
        finally
        {
            await sampling.CancelAsync();
            await sampler;
        }
    }

    public async Task<IReadOnlyList<Snapshot>> SnapshotsAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        var token = StorageToken(config);
        await using var session = await StartSessionAsync(config, repositoryId, RequireMasterKey(), token, cancellation);
        var api = await ReportingApiAsync(config, token, cancellation);
        ResticResult result;
        try
        {
            result = await Restic.RunAsync(ResticCommand.Snapshots(session.Context), null, cancellation);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            Report(api, config, "Failed to get repository snapshot listing", new() { ["repositoryId"] = repositoryId, ["error"] = error });
            throw;
        }

        if (result.ExitCode != ResticExitCode.Success)
        {
            var detail = ResticCommand.FailureMessage(result);
            Report(api, config, "Failed to get repository snapshot listing", new() { ["repositoryId"] = repositoryId, ["error"] = detail });
            throw new EngineException(EngineError.Restic, detail, result.ExitCode);
        }

        try
        {
            return ResticOutput.ParseSnapshots(result.Stdout).OrderByDescending(snapshot => snapshot.Time).ToList();
        }
        catch (UnreadableSnapshotTimeException error)
        {
            throw new FormatException(string.Format(CultureInfo.CurrentCulture, Text.ErrorSnapshotTimeUnreadable, error.ShortId), error);
        }
    }

    public async Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(AppConfig config, string snapshotId, string path, CancellationToken cancellation = default)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        var token = StorageToken(config);
        await using var session = await StartSessionAsync(config, repositoryId, RequireMasterKey(), token, cancellation);
        var result = await Restic.RunAsync(ResticCommand.Ls(session.Context, snapshotId, path), null, cancellation);
        if (result.ExitCode != ResticExitCode.Success)
        {
            var detail = ResticCommand.FailureMessage(result);
            var api = await ReportingApiAsync(config, token, cancellation);
            Report(api, config, "Failed to list snapshot files", new() { ["repositoryId"] = repositoryId, ["snapshotId"] = snapshotId, ["error"] = detail });
            throw new EngineException(EngineError.Restic, detail, result.ExitCode);
        }

        return SnapshotListing.Parse(result.Stdout, path);
    }

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<RestoreItem> items, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        RestoringAsync(config, snapshotId, items.Count == 0, new(), support, async (session, restored) =>
        {
            for (var index = 0; index < items.Count; index++)
            {
                var reporter = new RestoreReporter(index + 1, items.Count, new RestoreBatch.Folder(items[index]).Name, onActivity);
                restored.Add(await RestoreFolderAsync(items[index], snapshotId, session, reporter, restored.Names, cancellation));
            }
        }, cancellation);

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<SnapshotEntry> selection, string target, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        RestoringAsync(config, snapshotId, selection.Count == 0, new() { ["itemCount"] = selection.Count }, support, async (session, restored) =>
        {
            var batches = RestorePlan.Batches(selection, target);
            for (var index = 0; index < batches.Count; index++)
            {
                var reporter = new RestoreReporter(index + 1, batches.Count, batches[index].Name, onActivity);
                switch (batches[index])
                {
                    case RestoreBatch.Folder folder:
                        restored.Add(await RestoreFolderAsync(folder.Item, snapshotId, session, reporter, restored.Names, cancellation));
                        break;
                    case RestoreBatch.Children children:
                        await RestoreChildrenAsync(children.Entries, children.Parent, target, snapshotId, session, reporter, restored, cancellation);
                        break;
                }
            }
        }, cancellation);

    private async Task<IReadOnlyList<string>> RestoringAsync(
        AppConfig config, string snapshotId, bool isEmpty, Dictionary<string, object?> extraData, ISupportLogSink? support, Func<Session, RestoredItems, Task> body, CancellationToken cancellation)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        if (isEmpty) throw new EngineException(EngineError.NoFolders);
        var token = StorageToken(config);
        var masterKey = RequireMasterKey();
        using var claim = Claim(support);
        await using var session = await StartSessionAsync(config, repositoryId, masterKey, token, cancellation);
        var api = await ReportingApiAsync(config, token, cancellation);
        var data = new Dictionary<string, object?>(extraData) { ["repositoryId"] = repositoryId, ["snapshotId"] = snapshotId };
        Report(api, config, "Running repository snapshot restore", data);
        var restored = new RestoredItems();
        try
        {
            await body(session, restored);
        }
        catch (RestoreIncompleteException incomplete)
        {
            data["error"] = incomplete.Cause is OperationCanceledException ? "cancelled" : incomplete.Cause.Message;
            Report(api, config, "Finished repository snapshot restore", data);
            throw new RestoreIncompleteException(incomplete.Cause, [.. restored.Paths, .. incomplete.Restored], incomplete.LeftoverStaging);
        }
        catch (Exception error) when (restored.Paths.Count > 0)
        {
            data["error"] = error is OperationCanceledException ? "cancelled" : error.Message;
            Report(api, config, "Finished repository snapshot restore", data);
            throw new RestoreIncompleteException(error, restored.Paths, null);
        }
        catch (Exception error)
        {
            data["error"] = error is OperationCanceledException ? "cancelled" : error.Message;
            Report(api, config, "Finished repository snapshot restore", data);
            throw;
        }

        Report(api, config, "Finished repository snapshot restore", data);
        return restored.Paths;
    }

    private async Task<string> RestoreFolderAsync(RestoreItem item, string snapshotId, Session session, RestoreReporter reporter, IReadOnlySet<string> taken, CancellationToken cancellation)
    {
        var target = RestorePlan.ClaimTarget(item, taken, Environment.CreateRestoreDirectory);
        try
        {
            await RunRestoreAsync(ResticCommand.Restore(session.Context, snapshotId, target, item.SnapshotPath), reporter, cancellation);
        }
        catch (Exception error)
        {
            throw new RestoreIncompleteException(error, [target], null);
        }

        reporter.Finished();
        return target;
    }

    private async Task RestoreChildrenAsync(
        IReadOnlyList<SnapshotEntry> children, string parent, string target, string snapshotId, Session session, RestoreReporter reporter, RestoredItems restored, CancellationToken cancellation)
    {
        var staging = RestorePlan.ClaimStaging(target, children.Select(child => RestorePlan.NameKey(child.Name)).ToHashSet(), Environment.CreateRestoreStaging);
        try
        {
            await RunRestoreAsync(ResticCommand.Restore(session.Context, snapshotId, staging, parent, children.Select(child => child.Name).ToList()), reporter, cancellation);
            foreach (var child in children)
            {
                var source = Path.Combine(staging, child.Name);
                restored.Add(RestorePlan.ClaimName(child, target, restored.Names, destination => Environment.MoveRestoredItem(source, destination)));
            }
        }
        catch (Exception error)
        {
            RemoveStaging(staging, error);
            throw;
        }

        RemoveStaging(staging, null);
        reporter.Finished();
    }

    private void RemoveStaging(string staging, Exception? failure)
    {
        try
        {
            Environment.RemoveRestoreStaging(staging);
        }
        catch (Exception error)
        {
            throw new RestoreIncompleteException(failure ?? error, [], staging);
        }
    }

    private async Task RunRestoreAsync(ResticInvocation invocation, RestoreReporter reporter, CancellationToken cancellation)
    {
        reporter.Started();
        var result = await Restic.RunAsync(invocation, reporter.Received, cancellation);
        if (result.ExitCode != ResticExitCode.Success)
        {
            throw new EngineException(EngineError.Restic, ResticCommand.FailureMessage(result), result.ExitCode);
        }
    }

    public async Task<IReadOnlyList<RemoteRepository>> RepositoriesAsync(AppConfig config, CancellationToken cancellation = default)
    {
        if (config.UsesS3)
        {
            var stored = await S3For(config).ListRepositoriesAsync(cancellation);
            return stored.Select(repository => new RemoteRepository(repository.Id, repository.Name ?? repository.Id, false, ConnectionType: repository.ConnectionType)).ToList();
        }

        var token = AccessToken();
        var server = await ServerInfoAsync(config.ServerUrl, cancellation);
        return await Environment.MakeApi(server.ApiRoot, token).ListRepositoriesAsync(cancellation);
    }

    public async Task<IReadOnlyList<RemoteRepository>> WindowsRepositoriesAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositories = await RepositoriesAsync(config, cancellation);
        return repositories
            .Where(repository => repository.ConnectionType == YuccaClient.ConnectionType)
            .OrderByDescending(repository => string.Equals(repository.Name, config.Host, StringComparison.OrdinalIgnoreCase))
            .ThenByDescending(repository => repository.LastBackup.HasValue)
            .ThenByDescending(repository => repository.LastBackup)
            .ThenBy(repository => repository.Name, StringComparer.Ordinal)
            .ToList();
    }

    public async Task<IReadOnlyList<RemoteRepository>> OtherRepositoriesAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositories = await RepositoriesAsync(config, cancellation);
        return repositories.Where(repository => repository.Id != config.RepositoryId).OrderBy(repository => repository.Name).ToList();
    }

    public async Task<bool> VerifyMasterKeyAsync(string masterKey, AppConfig config, string repositoryId, CancellationToken cancellation = default)
    {
        var normalized = RepositoryKeys.NormalizedMasterKey(masterKey) ?? throw new InvalidMasterKeyException();
        var token = StorageToken(config);
        using var claim = Claim();
        await using var session = await StartSessionAsync(config, repositoryId, normalized, token, cancellation);
        var result = await Restic.RunAsync(ResticCommand.CatConfig(session.Context), null, cancellation);
        return result.ExitCode switch
        {
            ResticExitCode.Success => true,
            ResticExitCode.WrongPassword => false,
            _ => throw new EngineException(EngineError.Restic, ResticCommand.FailureMessage(result), result.ExitCode),
        };
    }

    public async Task<ExistingBackupUnlock> UnlockExistingRepositoryAsync(string repositoryId, string key, bool isStored, AppConfig config, CancellationToken cancellation = default)
    {
        var verified = await VerifyMasterKeyAsync(key, config, repositoryId, cancellation);
        if (!verified) return isStored ? ExistingBackupUnlock.NeedsKey : ExistingBackupUnlock.WrongKey;
        cancellation.ThrowIfCancellationRequested();
        ImportMasterKey(key);
        return ExistingBackupUnlock.Unlocked;
    }

    public async Task CheckKeyAsync(string key, IReadOnlyList<string> repositoryIds, AppConfig config, Action<string, StoredKeyCheck> onCheck, CancellationToken cancellation = default)
    {
        foreach (var repositoryId in repositoryIds)
        {
            if (cancellation.IsCancellationRequested) return;
            onCheck(repositoryId, StoredKeyCheck.Checking);
            StoredKeyCheck check;
            try
            {
                var verified = await VerifyMasterKeyAsync(key, config, repositoryId, cancellation);
                check = verified ? StoredKeyCheck.Opens : StoredKeyCheck.DoesNotOpen;
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch (Exception)
            {
                check = StoredKeyCheck.Unknown;
            }

            onCheck(repositoryId, check);
        }
    }

    internal string AccessToken() => Environment.Secrets.Get(SecretKey.AccessToken) ?? throw new EngineException(EngineError.NotLoggedIn);

    internal string? StorageToken(AppConfig config)
    {
        if (!config.UsesS3) return AccessToken();
        S3Secret();
        return null;
    }

    internal string S3Secret() => Environment.Secrets.Get(SecretKey.S3SecretAccessKey) ?? throw new EngineException(EngineError.MissingStorageKey);

    private IS3Storage S3For(AppConfig config) => Environment.MakeS3(config.ActiveS3 ?? throw new EngineException(EngineError.NoRepository), S3Secret());

    internal async Task<IYuccaRepositoryApi?> ReportingApiAsync(AppConfig config, string? token, CancellationToken cancellation)
    {
        if (config.UsesS3 || token is null) return null;
        var server = await ServerInfoAsync(config.ServerUrl, cancellation);
        return Environment.MakeApi(server.ApiRoot, token);
    }

    internal string RequireMasterKey() => StoredMasterKey() ?? throw new EngineException(EngineError.MissingMasterKey);

    internal async Task<ServerInfo> ServerInfoAsync(Uri url, CancellationToken cancellation)
    {
        lock (gate)
        {
            if (serverCache.TryGetValue(url, out var cached)) return cached;
        }

        var server = await Environment.Discover(url, cancellation);
        lock (gate)
        {
            serverCache[url] = server;
        }

        return server;
    }

    internal void Report(IYuccaRepositoryApi? api, AppConfig config, string summary, Dictionary<string, object?> data)
    {
        if (api is null || config.TelemetryConsentedAt is null) return;
        var log = Environment.Telemetry.Log(summary, data, Environment.AppVersion);
        outbox.Enqueue(deadline => api.SubmitStructuredLogAsync(log, deadline));
    }

    private void Measure(AppConfig config, Func<CancellationToken, Task> submit)
    {
        if (config.TelemetryConsentedAt is null) return;
        outbox.Enqueue(submit);
    }

    private IResticExecuting Restic => support is { } sink ? new RecordingRestic(Environment.Restic, sink) : Environment.Restic;

    internal IDisposable Claim(ISupportLogSink? support = null)
    {
        lock (gate)
        {
            if (running) throw new EngineException(EngineError.Busy);
            running = true;
            this.support = support;
        }

        return new Release(this);
    }

    private sealed class Release(BackupEngine engine) : IDisposable
    {
        public void Dispose()
        {
            lock (engine.gate)
            {
                engine.running = false;
                engine.support = null;
            }
        }
    }

    private async Task<bool> IsFutoResticAsync()
    {
        if (futoRestic is { } cached) return cached;
        try
        {
            var result = await Restic.RunAsync(ResticCommand.Version());
            futoRestic = result.ExitCode == ResticExitCode.Success && ResticOutput.ParseVersion(result.Stdout).Contains("+futo.");
        }
        catch (Exception)
        {
            futoRestic = false;
        }

        return futoRestic.Value;
    }

    internal async Task<Session> StartSessionAsync(AppConfig config, string repositoryId, string masterKey, string? token, CancellationToken cancellation)
    {
        if (config.UsesS3) return await StartS3SessionAsync(config, config.S3 ?? throw new EngineException(EngineError.NoRepository), repositoryId, masterKey);
        var accessToken = token ?? throw new EngineException(EngineError.NotLoggedIn);
        var server = await ServerInfoAsync(config.ServerUrl, cancellation);
        var proxy = await Environment.ProxyLauncher.StartAsync(server.ApiRoot, config.Throttle, cancellation);
        try
        {
            var connections = ResolvedConnections(config, server, Environment.ProcessorCount);
            var isFutoRestic = await IsFutoResticAsync();
            var context = new ResticContext(
                ResticProxyUrls.Repository(proxy.Address, repositoryId, accessToken),
                RepositoryKeys.Password(masterKey, repositoryId),
                Environment.CacheDirectory,
                connections,
                Math.Clamp(server.ResticPackSizeMiB, ResticContext.MinPackSizeMiB, ResticContext.MaxPackSizeMiB),
                isFutoRestic ? 64 : null,
                config.ReadConcurrency is { } read ? Math.Max(1, read) : null);
            var watch = Environment.WatchNetworkChanges(() => _ = proxy.NetworkChangedAsync());
            return new Session(proxy, context, watch);
        }
        catch
        {
            await proxy.DisposeAsync();
            throw;
        }
    }

    private async Task<Session> StartS3SessionAsync(AppConfig config, S3Storage s3, string repositoryId, string masterKey)
    {
        var access = new ResticS3Access(s3.AccessKeyId, S3Secret(), s3.SigningRegion, s3.InsecureTls);
        var isFutoRestic = await IsFutoResticAsync();
        var context = new ResticContext(
            s3.ResticRepository(repositoryId),
            RepositoryKeys.Password(masterKey, repositoryId),
            Environment.CacheDirectory,
            ResolvedConnections(config, null, Environment.ProcessorCount),
            null,
            isFutoRestic ? 64 : null,
            config.ReadConcurrency is { } read ? Math.Max(1, read) : null)
        {
            S3 = access,
            UploadLimitKiB = UploadLimitKiB(config.Throttle, TimeZoneInfo.ConvertTime(Environment.Now(), Environment.TimeZone).DateTime),
        };
        return new Session(null, context, new Unwatched());
    }

    public static int? UploadLimitKiB(Throttle throttle, DateTime localTime) =>
        throttle.ActiveLimit(localTime) is { } bytesPerSecond ? (int)Math.Clamp(bytesPerSecond / 1024, 1, int.MaxValue) : null;

    public static int ResolvedConnections(AppConfig config, ServerInfo? server, int processorCount) =>
        config.UploadConnections is { } chosen ? Math.Max(1, chosen)
        : config.UsesS3 ? S3DefaultConnections
        : server is not null && int.TryParse(server.ConnectionsMath.Trim(), out var math) ? Math.Max(1, math)
        : Math.Max(1, processorCount);
}

internal sealed class BackingUpActivity(Throttle throttle, bool measuresUpload)
{
    private readonly Lock gate = new();
    private readonly UploadSpeedMeter meter = new(throttle);
    private readonly TimeLeftEstimate estimate = new();
    private BackupProgress? progress;

    public EngineActivity Progressed(BackupProgress reported, double atSeconds)
    {
        lock (gate)
        {
            var estimated = reported with { SecondsRemaining = estimate.SecondsLeft(reported, atSeconds) };
            progress = estimated;
            return new EngineActivity.BackingUp(estimated, measuresUpload ? meter.Speed : null);
        }
    }

    public EngineActivity? Sampled(long uploadedBytes, double atSeconds)
    {
        lock (gate)
        {
            var speed = meter.Record(uploadedBytes, atSeconds);
            return progress is null ? null : new EngineActivity.BackingUp(progress, speed);
        }
    }
}

internal sealed class RestoreReporter(int part, int partCount, string name, Action<EngineActivity> onActivity)
{
    private readonly RestoreStep step = new(part, partCount, name);
    private RestoreProgress? summary;

    public void Started() => onActivity(new EngineActivity.Restoring(step));

    public void Received(string line)
    {
        switch (ResticOutput.ParseRestoreLine(line))
        {
            case (false, var progress):
                onActivity(new EngineActivity.Restoring(step with { Progress = progress }));
                break;
            case (true, var progress):
                summary = progress;
                break;
        }
    }

    public void Finished()
    {
        if (summary is { } done)
        {
            onActivity(new EngineActivity.Restoring(step with { Progress = done }));
        }
    }
}

internal sealed class BackupOutput
{
    private readonly Lock gate = new();
    private BackupSummary? summary;
    private string? lastError;

    public BackupSummary? Summary
    {
        get
        {
            lock (gate)
            {
                return summary;
            }
        }
    }

    public string? LastError
    {
        get
        {
            lock (gate)
            {
                return lastError;
            }
        }
    }

    public void Record(ResticMessage message)
    {
        lock (gate)
        {
            switch (message)
            {
                case ResticMessage.Summary value:
                    summary = value.Value;
                    break;
                case ResticMessage.Error error:
                    lastError = error.Message;
                    break;
            }
        }
    }
}
