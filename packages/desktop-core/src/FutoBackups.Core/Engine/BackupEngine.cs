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

    private const string CacheDirectoryTagSignature = "Signature: 8a477f597d28d172789f06886806bc55";

    internal static readonly TimeSpan ServerInfoLifetime = TimeSpan.FromMinutes(5);

    private readonly Outbox outbox;
    // The snapshot helper runs one backup per user at a time and ties each disk snapshot to that one restic run
    private Task diskSnapshotRun = Task.CompletedTask;
    private readonly Telemetry telemetry;
    private readonly Dictionary<Uri, (ServerInfo Server, DateTimeOffset FetchedAt)> serverCache = [];
    private readonly Dictionary<(Uri ApiRoot, string Id), (RemoteRepository Repository, DateTimeOffset FetchedAt)> repositoryCache = [];
    private readonly Lock gate = new();
    private readonly Lock snapshotTemporaryDirectoryGate = new();
    private bool running;
    private ISupportLogSink? support;
    private bool? futoRestic;
    private IResticProxyHandle? liveProxy;
    private int liveShares = 1;
    private BackingUpActivity? liveTracker;
    private Throttle liveThrottle = Throttle.Unthrottled;
    private Task scheduleReports = Task.CompletedTask;
    private ReportedSchedule? reportedSchedule;
    private ReportedSchedule? latestSchedule;

    private sealed record ReportedSchedule(Uri ServerUrl, string Token, string RepositoryId, ScheduleReport Report);

    public BackupEngine(EngineEnvironment environment)
    {
        Environment = environment;
        outbox = new Outbox(environment.TelemetryTimeout);
        telemetry = new Telemetry(environment.Platform.TelemetryClient);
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
        IResticProxyHandle? proxy;
        Throttle shared;
        lock (gate)
        {
            if (!running) return;
            liveThrottle = throttle;
            shared = throttle.SharedBy(liveShares);
            if (liveTracker is { } tracker)
            {
                tracker.Limit = shared;
            }

            proxy = liveProxy;
        }

        if (proxy is not null)
        {
            await SendThrottleAsync(proxy, shared);
        }
    }

    private async Task GoLiveAsync(IResticProxyHandle proxy, Throttle startedWith, CancellationToken cancellation)
    {
        var applied = startedWith;
        while (true)
        {
            Throttle latest;
            lock (gate)
            {
                latest = liveThrottle.SharedBy(liveShares);
                if (latest == applied)
                {
                    liveProxy = proxy;
                    return;
                }
            }

            await SendThrottleAsync(proxy, latest).WaitAsync(cancellation);
            applied = latest;
        }
    }

    private BackingUpActivity TrackBackingUp()
    {
        lock (gate)
        {
            liveTracker = new BackingUpActivity(liveThrottle.SharedBy(liveShares));
            return liveTracker;
        }
    }

    private static async Task SendThrottleAsync(IResticProxyHandle proxy, Throttle throttle)
    {
        try
        {
            await proxy.SetThrottleAsync(throttle);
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
            var existing = await RepositoriesOfThisTypeAsync(config, cancellation);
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
        Remember(server, [created]);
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

        await storage.WriteMetadataAsync(repositoryId, config.Host, Environment.Platform.ConnectionType, cancellation);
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
        await S3For(config).WriteMetadataAsync(repositoryId, name, Environment.Platform.ConnectionType, cancellation);
        return new RemoteRepository(repositoryId, name, false, ConnectionType: Environment.Platform.ConnectionType);
    }

    public IReadOnlyList<BackupDestination> Destinations(AppConfig config) =>
        config.RunDestinations(Environment.Secrets.Get(SecretKey.AccessToken) is not null);

    private IReadOnlyList<BackupDestination> RequireDestinations(AppConfig config)
    {
        var destinations = Destinations(config);
        if (destinations.Count > 0) return destinations;
        throw new EngineException(config.RepositoryId is null ? EngineError.NoRepository : EngineError.NotLoggedIn);
    }

    public Task<BackupRun> BackupAsync(AppConfig config, Action<BackupDestination, EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        BackupAsync(config, onActivity, support, null, cancellation);

    public async Task<BackupRun> BackupAsync(AppConfig config, Action<BackupDestination, EngineActivity> onActivity, ISupportLogSink? support, Func<bool>? isInterrupted, CancellationToken cancellation)
    {
        var destinations = RequireDestinations(config);
        if (config.Folders.Count == 0) throw new EngineException(EngineError.NoFolders);
        var masterKey = RequireMasterKey();
        using var claim = Claim(support, config.Throttle);
        var folders = config.Folders.ToList();
        using var scanCancellation = new CancellationTokenSource();
        Task<CloudOnlySkip?>? cloudOnlyScan = null;
        Task<CloudOnlySkip?> ScanCloudOnly(IReadOnlyList<string> excludes)
        {
            lock (gate)
            {
                return cloudOnlyScan ??= Task.Run(() => Environment.CloudOnlyScanner.Scan(folders, excludes, scanCancellation.Token), CancellationToken.None);
            }
        }

        var order = config.BackupOrder;
        var sequential = order.IsSequential() && destinations.Count > 1;
        var shares = sequential ? 1 : destinations.Count;
        lock (gate)
        {
            liveShares = shares;
        }

        try
        {
            async Task<RunRecord> Run(BackupDestination destination)
            {
                try
                {
                    Throttle throttle;
                    lock (gate)
                    {
                        throttle = liveThrottle.SharedBy(liveShares);
                    }

                    return await BackupDestinationAsync(config.For(destination) with { Throttle = throttle }, masterKey, ScanCloudOnly, activity => onActivity(destination, activity), isInterrupted, cancellation);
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

    private async Task<RunRecord> BackupDestinationAsync(
        AppConfig config, string masterKey, Func<IReadOnlyList<string>, Task<CloudOnlySkip?>> scanCloudOnly, Action<EngineActivity> onActivity, Func<bool>? isInterrupted, CancellationToken cancellation)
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
        string? snapshotFailure = null;
        string? readLiveMessage = null;
        DiskSnapshotRun? snapshotRun = null;
        TagCorrection? correction = null;
        string? predictedTag = null;
        string? actualTag = null;
        CleanUpOutcome? cleanUp = null;
        IYuccaRepositoryApi? api = null;
        Task<CloudOnlySkip?>? cloudOnlyScan = null;
        var output = new BackupOutput();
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
                await GoLiveAsync(proxy, config.Throttle, cancellation);
            }

            await Restic.RunAsync(ResticCommand.Unlock(session.Context), null, cancellation);
            cancellation.ThrowIfCancellationRequested();
            var folders = config.Folders.ToList();
            var excludes = Exclusions.EndingWith(await Task.Run(() => Environment.AlwaysExcluded(folders), cancellation), config.Excludes, Style);
            cloudOnlyScan = scanCloudOnly(excludes);
            DiskSnapshotPlan? plan = null;
            void ReadLive(string code, string text)
            {
                snapshotFailure = code;
                readLiveMessage = text;
                Report(api, config, "Failed to create disk snapshot", new() { ["repositoryId"] = repositoryId, ["error"] = code });
            }

            var overCapacity = false;
            if (config.UsesDiskSnapshots && Environment.DiskSnapshots is { } probing)
            {
                try
                {
                    plan = new DiskSnapshotPlan(await probing.ProbeAsync(folders, cancellation));
                    if (folders.Count > DiskSnapshotCapacity.MostFolders(probing))
                    {
                        overCapacity = true;
                        ReadLive(DiskSnapshotFailures.TooManyFolders, DiskSnapshotFailures.ReadLiveText(DiskSnapshotFailures.TooManyFolders, DiskSnapshotCapacity.MostFolders(probing).ToString(CultureInfo.CurrentCulture)));
                    }
                }
                catch (DiskSnapshotsUnavailableException unavailable)
                {
                    ReadLive(unavailable.Code, DiskSnapshotFailures.ReadLiveText(unavailable.Code, unavailable.Message));
                }
            }

            var skippedEveryRun = DiskSnapshotPlan.NotBackedUp([.. plan?.Skipped.Where(unit => DiskSnapshotReasons.IsSkippedEveryRun(unit.Reason)) ?? [], .. await Environment.SkippedMounts.FindAsync(folders, cancellation)], folders, excludes, Style);
            var skippedFromSnapshots = DiskSnapshotPlan.NotBackedUp([.. plan?.Skipped ?? [], .. skippedEveryRun], folders, excludes, Style);
            var liveExcludes = DiskSnapshotPlan.Excluding(excludes, skippedEveryRun, folders, Style);
            var snapshotExcludes = DiskSnapshotPlan.Excluding(excludes, skippedFromSnapshots, folders, Style);
            var skipped = skippedEveryRun;
            async Task<ResticResult> BackUpLiveAsync()
            {
                var direct = ResticCommand.Backup(session.Context, folders, liveExcludes, config.Host, Environment.Platform);
                var (liveLines, liveArguments) = DiskSnapshotRestic.SplitExcludes(liveExcludes);
                if (skippedEveryRun.Count == 0 || DiskSnapshotRestic.IsWithinArgumentBudget(direct) || liveLines.Count == 0)
                {
                    return await RunBackupCommandAsync(direct, Restic, session.Proxy, output, onActivity, cancellation);
                }

                // Keeping chosen folders on a skipped mount takes patterns that grow with the square of their path length, past what arguments can hold
                using var excludeFile = await DiskSnapshotRestic.WriteExcludeFileAsync(liveLines, PrepareSnapshotTemporaryDirectory(), cancellation);
                return await RunBackupCommandAsync(
                    DiskSnapshotRestic.WithExcludeFile(ResticCommand.Backup(session.Context, folders, liveArguments, config.Host, Environment.Platform), excludeFile.Name, Style),
                    Restic, session.Proxy, output, onActivity, cancellation);
            }

            ResticResult result;
            var tag = overCapacity ? null : plan?.Tag(snapshotExcludes, Style);
            List<string> writable = [];
            try
            {
                writable = tag is null ? [] : SnapshotWritableDirectories();
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                ReadLive(DiskSnapshotFailures.CreateFailed, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, error.Message));
                tag = null;
            }

            if (tag is not null && plan?.SkippedHolding(writable, Style) is { } unreachable)
            {
                ReadLive(DiskSnapshotFailures.WritableSkipped, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotWritableSkipped, unreachable)));
                tag = null;
            }

            if (tag is not null && Environment.DiskSnapshots is { } backups)
            {
                predictedTag = config.IsWriteOnce ? null : tag;
                try
                {
                    var fromSnapshots = new DiskSnapshotRestic(backups, folders, writable, SnapshotEnvironment(), () => onActivity(new EngineActivity.Finishing(FinishingStep.RemovingDiskSnapshot)));
                    var (snapshotLines, snapshotArguments) = DiskSnapshotRestic.SplitExcludes(snapshotExcludes);
                    using var excludeFile = await DiskSnapshotRestic.WriteSnapshotExcludeFileAsync(snapshotLines, SnapshotTemporaryDirectory, cancellation);
                    var snapshotBackup = DiskSnapshotRestic.WithExcludeFile(
                        ResticCommand.Backup(session.Context, folders, snapshotArguments, config.Host, Environment.Platform, predictedTag is null ? [] : [predictedTag]), excludeFile.Name, Style);
                    if (!DiskSnapshotRestic.IsWithinArgumentBudget(snapshotBackup))
                    {
                        throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.ExcludesTooLong, Text.DiskSnapshotExcludesTooLong);
                    }

                    var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                    Task previous;
                    lock (gate)
                    {
                        previous = diskSnapshotRun;
                        diskSnapshotRun = finished.Task;
                    }

                    try
                    {
                        await previous.WaitAsync(cancellation);
                        result = await RunBackupCommandAsync(snapshotBackup, Wrapped(fromSnapshots), session.Proxy, output, onActivity, cancellation, fromSnapshots);
                    }
                    finally
                    {
                        _ = previous.ContinueWith(_ => finished.SetResult(), CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
                    }

                    skipped = skippedFromSnapshots;
                    snapshotRun = fromSnapshots.Run;
                    if (snapshotRun is not null)
                    {
                        var readFolders = snapshotRun.Folders.Where(unit => unit.Source != DiskSnapshotSource.Skipped).Select(unit => unit.Path);
                        var skippedInRun = snapshotRun.Folders.Concat(snapshotRun.Nested).Where(unit => unit.Source == DiskSnapshotSource.Skipped);
                        skipped = DiskSnapshotPlan.NotBackedUp(skipped.Concat(skippedInRun), readFolders, excludes, Style);
                        actualTag = DiskSnapshotPlan.TagFor(snapshotRun.Folders, snapshotRun.Nested, snapshotExcludes, Style);
                        if (predictedTag is not null && actualTag != predictedTag && output.Summary?.SnapshotId is { } snapshotId)
                        {
                            correction = await CorrectTagAsync(session, api, config, repositoryId, snapshotId, predictedTag, actualTag, cancellation);
                        }
                    }
                }
                catch (DiskSnapshotsUnavailableException unavailable)
                {
                    ReadLive(unavailable.Code, DiskSnapshotFailures.ReadLiveText(unavailable.Code, unavailable.Message));
                    output = new BackupOutput();
                    result = await BackUpLiveAsync();
                }
            }
            else
            {
                result = await BackUpLiveAsync();
            }

            summary = output.Summary;
            var skippedWarnings = DiskSnapshotPlan.Warnings(skipped);
            if (result.ExitCode == ResticExitCode.Success && skippedWarnings.Count == 0)
            {
                status = BackupStatus.Complete;
                message = readLiveMessage;
            }
            else if (result.ExitCode == ResticExitCode.Success)
            {
                status = BackupStatus.Warn;
                warnings = new BackupWarnings([.. skippedWarnings.Take(BackupWarnings.ItemLimit)], skippedWarnings.Count, DiskSnapshotPlan.SkippedEveryRun(skipped));
                message = Joined(skipped.Count == 1 ? DiskSnapshotReasons.SkippedMessage(skipped[0]) : warnings.Summary, readLiveMessage);
            }
            else if (result.ExitCode == ResticExitCode.CouldNotReadSource)
            {
                status = BackupStatus.Warn;
                var unread = BackupWarnings.Collect(result.Stderr, Environment.Platform.PathStyle);
                warnings = new BackupWarnings([.. skippedWarnings.Concat(unread.Items).Take(BackupWarnings.ItemLimit)], skippedWarnings.Count + unread.Total, DiskSnapshotPlan.SkippedEveryRun(skipped));
                message = Joined(warnings.Summary ?? ResticOutput.LastItemError(result.Stderr) ?? output.LastError ?? ResticCommand.FailureMessage(result), readLiveMessage);
            }
            else if (result.ExitCode == ResticExitCode.Interrupted)
            {
                status = BackupStatus.Incomplete;
            }
            else
            {
                status = BackupStatus.Failed;
                var detail = ResticCommand.FailureMessage(result);
                message = ErrorMessage.ResticText(detail, config.DestinationDisplayName);
                failureDetail = detail;
            }

            var pruneInterrupted = false;
            var prunes = result.ExitCode == ResticExitCode.Success && skipped.Count == 0;
            var retention = config.SnapshotRetention;
            ResticInvocation? forget = null;
            if (prunes && !retention.IsKeepAll)
            {
                try
                {
                    var writeOnce = (api is null ? null : await IsWriteOnceOnServerAsync(api, repositoryId, Environment.WriteOnceCheckTimeout, cancellation)) ?? config.IsWriteOnce;
                    if (!writeOnce)
                    {
                        forget = ResticCommand.Forget(session.Context, config.Host, retention);
                        if (forget is null)
                        {
                            message = Joined(message, Text.ErrorKeptOldSnapshots);
                            Report(api, config, "Skipped repository prune", new() { ["repositoryId"] = repositoryId, ["error"] = "invalid retention policy" });
                        }
                    }
                }
                catch (OperationCanceledException)
                {
                    pruneInterrupted = true;
                    message = Joined(message, Text.ErrorDeletingOldSnapshotsStopped);
                }
            }

            if (forget is not null)
            {
                onActivity(new EngineActivity.Pruning());
                Report(api, config, "Running repository prune", new() { ["repositoryId"] = repositoryId, ["retentionPolicy"] = retention.TelemetryValue });
                string? pruneError = null;
                string? cleanUpMessage = null;
                var pruneStartedAt = Environment.Now();
                try
                {
                    var forgot = await Restic.RunAsync(forget, null, cancellation);
                    if (forgot.ExitCode != ResticExitCode.Success)
                    {
                        pruneError = ResticCommand.FailureMessage(forgot);
                        cleanUpMessage = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, pruneError);
                    }
                }
                catch (OperationCanceledException)
                {
                    pruneInterrupted = true;
                    pruneError = "cancelled";
                    cleanUpMessage = Text.ErrorDeletingOldSnapshotsStopped;
                }
                catch (Exception error)
                {
                    pruneError = error.ToString();
                    cleanUpMessage = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotDeleteOldSnapshots, error.Message);
                }

                message = Joined(message, cleanUpMessage);
                var cleanUpStatus = pruneError is null ? BackupStatus.Complete : pruneInterrupted ? BackupStatus.Cancelled : BackupStatus.Failed;
                cleanUp = new CleanUpOutcome(cleanUpStatus, pruneStartedAt, Environment.Now(), cleanUpMessage);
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
        catch (DiskSnapshotBackupRefusedException refused)
        {
            status = BackupStatus.Failed;
            message = refused.IsBusy ? Text.DiskSnapshotBusy : string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, refused.Message);
            failureDetail = refused.ToString();
            caughtFailure = refused;
        }
        catch (DiskSnapshotBackupLostException lost)
        {
            status = BackupStatus.Failed;
            message = Text.DiskSnapshotLost;
            failureDetail = lost.ToString();
            caughtFailure = lost;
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
                lock (gate)
                {
                    liveProxy = null;
                    liveTracker = null;
                }
            }
        }

        if (status is BackupStatus.Complete or BackupStatus.Warn)
        {
            message = WithTagCorrectionNote(message, correction);
        }

        CloudOnlySkip? cloudOnlySkipped = null;
        if (cloudOnlyScan is not null && status is BackupStatus.Complete or BackupStatus.Warn)
        {
            if (!cloudOnlyScan.IsCompleted)
            {
                onActivity(new EngineActivity.Finishing(FinishingStep.CheckingCloudOnlyFiles));
            }

            try
            {
                cloudOnlySkipped = await cloudOnlyScan.WaitAsync(cancellation);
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
        if (status is BackupStatus.Cancelled or BackupStatus.Failed && isInterrupted?.Invoke() == true)
        {
            status = BackupStatus.Incomplete;
            message = null;
        }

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

            if (snapshotRun is not null)
            {
                data["snapshotFolders"] = snapshotRun.Folders.Count(unit => unit.Source == DiskSnapshotSource.Snapshot);
                data["liveFolders"] = snapshotRun.Folders.Count(unit => unit.Source == DiskSnapshotSource.Live);
                data["liveReasons"] = snapshotRun.Folders.Concat(snapshotRun.Nested).Where(unit => unit.Source != DiskSnapshotSource.Snapshot).Select(unit => unit.Reason).Distinct().Order(StringComparer.Ordinal).ToArray();
                data["nestedUnits"] = snapshotRun.Nested.Count;
                data["snapshotTag"] = correction switch
                {
                    TagCorrection.NotCorrected => predictedTag,
                    TagCorrection.Unconfirmed => "unconfirmed",
                    _ => actualTag ?? "none",
                };
                if (actualTag != predictedTag)
                {
                    data["predictedSnapshotTag"] = predictedTag;
                }
            }

            if (status is BackupStatus.Failed or BackupStatus.Warn && message is not null)
            {
                data["error"] = failureDetail ?? message;
            }
            else if (snapshotFailure is not null)
            {
                data["error"] = $"disk snapshot: {snapshotFailure}";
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
            SnapshotId = (correction as TagCorrection.Corrected)?.NewId ?? summary?.SnapshotId,
            FilesNew = summary?.FilesNew,
            DataAdded = summary?.DataAdded,
            FilesProcessed = summary?.TotalFilesProcessed,
            BytesProcessed = summary?.TotalBytesProcessed,
            Message = message,
            CloudOnlySkipped = cloudOnlySkipped is { Count: > 0 } ? cloudOnlySkipped : null,
            Warnings = keptWarnings,
            CleanUp = cleanUp,
            FailedBeforeReading = status == BackupStatus.Failed && !output.ReadData,
        };
    }

    public async Task<long?> RepositorySizeAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositoryId = config.RepositoryId ?? throw new EngineException(EngineError.NoRepository);
        await using var session = await StartSessionAsync(config, repositoryId, RequireMasterKey(), StorageToken(config), cancellation);
        var stats = await Restic.RunAsync(ResticCommand.Stats(session.Context), null, cancellation);
        return stats.ExitCode == ResticExitCode.Success ? ResticOutput.ParseStatsTotalSize(stats.Stdout) : null;
    }

    private static async Task<bool?> IsWriteOnceOnServerAsync(IYuccaRepositoryApi api, string repositoryId, TimeSpan timeout, CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeout);
        try
        {
            var repositories = await api.ListRepositoriesAsync(deadline.Token);
            cancellation.ThrowIfCancellationRequested();
            return repositories.FirstOrDefault(repository => repository.Id == repositoryId)?.Worm;
        }
        catch (Exception)
        {
            cancellation.ThrowIfCancellationRequested();
            return null;
        }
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

    private abstract record TagCorrection
    {
        public sealed record Corrected(string NewId) : TagCorrection;

        public sealed record NotCorrected : TagCorrection;

        public sealed record Unconfirmed : TagCorrection;
    }

    private static string? Joined(string? first, string? second) =>
        string.IsNullOrEmpty(first) ? second : string.IsNullOrEmpty(second) ? first : first + " · " + second;

    private static string? WithTagCorrectionNote(string? message, TagCorrection? correction) => correction switch
    {
        TagCorrection.NotCorrected => message is null ? Text.DiskSnapshotTagNotCorrected : string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTagAlsoNotCorrected, message),
        TagCorrection.Unconfirmed => message is null ? Text.DiskSnapshotTagUnconfirmed : string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotTagAlsoUnconfirmed, message),
        _ => message,
    };

    private async Task<TagCorrection> CorrectTagAsync(Session session, IYuccaRepositoryApi? api, AppConfig config, string repositoryId, string snapshotId, string predicted, string? actual, CancellationToken cancellation)
    {
        object failure;
        using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation))
        {
            deadline.CancelAfter(Environment.TagCorrectionTimeout);
            try
            {
                var result = await Restic.RunAsync(ResticCommand.Retag(session.Context, snapshotId, predicted, actual), null, deadline.Token);
                if (result.ExitCode == ResticExitCode.Success && ResticOutput.ChangedSnapshotId(result.Stdout) is { } changed) return new TagCorrection.Corrected(changed);
                failure = ResticCommand.FailureMessage(result);
            }
            catch (Exception error)
            {
                failure = error is OperationCanceledException ? "cancelled" : error;
            }
        }

        var listing = await ListAfterTagCorrectionAsync(session, cancellation);
        if (listing.Snapshots is { } listed)
        {
            var original = listed.FirstOrDefault(snapshot => snapshot.Id == snapshotId);
            var corrected = listed.FirstOrDefault(snapshot => snapshot.Original == snapshotId && (actual is null ? !snapshot.Tags.Contains(predicted) : snapshot.Tags.Contains(actual)));
            if (corrected is not null)
            {
                if (original is not null)
                {
                    Report(api, config, "Disk snapshot tag correction left the original snapshot", new() { ["repositoryId"] = repositoryId, ["error"] = failure });
                }

                return new TagCorrection.Corrected(corrected.Id);
            }

            if (original is not null && original.Tags.Contains(predicted))
            {
                Report(api, config, "Failed to correct disk snapshot tag", new() { ["repositoryId"] = repositoryId, ["error"] = failure });
                return new TagCorrection.NotCorrected();
            }
        }

        Report(api, config, "Failed to correct disk snapshot tag", new() { ["repositoryId"] = repositoryId, ["error"] = failure, ["check"] = listing.Failure ?? "no matching snapshot" });
        return new TagCorrection.Unconfirmed();
    }

    private async Task<(IReadOnlyList<Snapshot>? Snapshots, object? Failure)> ListAfterTagCorrectionAsync(Session session, CancellationToken cancellation)
    {
        using var check = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        check.CancelAfter(Environment.TagCorrectionTimeout);
        try
        {
            var result = await Restic.RunAsync(ResticCommand.Snapshots(session.Context), null, check.Token);
            return result.ExitCode == ResticExitCode.Success ? (ResticOutput.ParseSnapshots(result.Stdout), null) : (null, ResticCommand.FailureMessage(result));
        }
        catch (Exception error)
        {
            return (null, error is OperationCanceledException ? "cancelled" : error);
        }
    }

    private async Task<ResticResult> RunBackupCommandAsync(
        ResticInvocation invocation, IResticExecuting restic, IResticProxyHandle? proxy, BackupOutput output, Action<EngineActivity> onActivity, CancellationToken cancellation, DiskSnapshotRestic? snapshots = null)
    {
        void Show(EngineActivity activity)
        {
            if (snapshots?.IsCleaningUp != true)
            {
                onActivity(activity);
            }
        }

        var tracker = proxy is null ? new BackingUpActivity(Throttle.Unthrottled, measuresUpload: false) : TrackBackingUp();
        using var sampling = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        var clock = Stopwatch.StartNew();
        var sampler = proxy is null ? Task.CompletedTask : Task.Run(async () =>
        {
            while (!sampling.IsCancellationRequested)
            {
                if (tracker.Sampled(proxy.UploadedBytes, clock.Elapsed.TotalSeconds) is { } activity)
                {
                    Show(activity);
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
            return await restic.RunAsync(invocation, line =>
            {
                var message = ResticOutput.ParseLine(line);
                output.Record(message);
                if (message is ResticMessage.Status status)
                {
                    Show(tracker.Progressed(status.Progress, clock.Elapsed.TotalSeconds));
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
            throw new PlainMessageException(string.Format(CultureInfo.CurrentCulture, Text.ErrorSnapshotTimeUnreadable, error.ShortId), error);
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
                var reporter = new RestoreReporter(index + 1, items.Count, new RestoreBatch.Folder(items[index]).Name(Style), onActivity);
                restored.Add(await RestoreFolderAsync(items[index], snapshotId, session, reporter, restored.Names, cancellation));
            }
        }, cancellation);

    public Task<IReadOnlyList<string>> RestoreAsync(AppConfig config, string snapshotId, IReadOnlyList<SnapshotEntry> selection, string target, Action<EngineActivity> onActivity, ISupportLogSink? support = null, CancellationToken cancellation = default) =>
        RestoringAsync(config, snapshotId, selection.Count == 0, new() { ["itemCount"] = selection.Count }, support, async (session, restored) =>
        {
            var batches = RestorePlan.Batches(selection, target, Style);
            for (var index = 0; index < batches.Count; index++)
            {
                var reporter = new RestoreReporter(index + 1, batches.Count, batches[index].Name(Style), onActivity);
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
        var restored = new RestoredItems(Style);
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
        var target = RestorePlan.ClaimTarget(item, taken, Style, Environment.CreateRestoreDirectory);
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
        var staging = RestorePlan.ClaimStaging(target, children.Select(child => RestorePlan.NameKey(child.Name, Style)).ToHashSet(), Style, Environment.CreateRestoreStaging);
        try
        {
            await RunRestoreAsync(ResticCommand.Restore(session.Context, snapshotId, staging, parent, children.Select(child => child.Name).ToList()), reporter, cancellation);
            foreach (var child in children)
            {
                var source = Style.Combine(staging, child.Name);
                restored.Add(RestorePlan.ClaimName(child, target, restored.Names, Style, destination => Environment.MoveRestoredItem(source, destination)));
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
        return Remember(server, await Environment.MakeApi(server.ApiRoot, token).ListRepositoriesAsync(cancellation));
    }

    public async Task<IReadOnlyList<RemoteRepository>> RepositoriesOfThisTypeAsync(AppConfig config, CancellationToken cancellation = default)
    {
        var repositories = await RepositoriesAsync(config, cancellation);
        return repositories
            .Where(repository => repository.ConnectionType == Environment.Platform.ConnectionType)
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
        (ServerInfo Server, DateTimeOffset FetchedAt) cached;
        bool known;
        lock (gate)
        {
            known = serverCache.TryGetValue(url, out cached);
            if (known && Environment.Now() - cached.FetchedAt < ServerInfoLifetime) return cached.Server;
        }

        try
        {
            var server = await Environment.Discover(url, cancellation);
            lock (gate)
            {
                serverCache[url] = (server, Environment.Now());
            }

            return server;
        }
        catch (Exception) when (known && !cancellation.IsCancellationRequested)
        {
            lock (gate)
            {
                serverCache[url] = (cached.Server, Environment.Now());
            }

            return cached.Server;
        }
    }

    internal void Report(IYuccaRepositoryApi? api, AppConfig config, string summary, Dictionary<string, object?> data)
    {
        if (api is null || config.TelemetryConsentedAt is null) return;
        var log = telemetry.Log(summary, data, Environment.AppVersion);
        outbox.Enqueue(deadline => api.SubmitStructuredLogAsync(log, deadline));
    }

    private void Measure(AppConfig config, Func<CancellationToken, Task> submit)
    {
        if (config.TelemetryConsentedAt is null) return;
        outbox.Enqueue(submit);
    }

    private IResticExecuting Restic => Wrapped(Environment.Restic);

    private string SnapshotTemporaryDirectory => Path.TrimEndingDirectorySeparator(Environment.CacheDirectory) + "-tmp";

    private IResticExecuting Wrapped(IResticExecuting restic)
    {
        var featured = Environment.Platform.ResticFeatures.Count > 0 ? new FeaturedRestic(restic, Environment.Platform.ResticFeatures) : restic;
        return support is { } sink ? new RecordingRestic(featured, sink) : featured;
    }

    private List<string> SnapshotWritableDirectories()
    {
        Directory.CreateDirectory(Environment.CacheDirectory);
        return [Environment.CacheDirectory, PrepareSnapshotTemporaryDirectory()];
    }

    private string PrepareSnapshotTemporaryDirectory()
    {
        var temporary = SnapshotTemporaryDirectory;
        lock (snapshotTemporaryDirectoryGate)
        {
            Directory.CreateDirectory(temporary);
            File.WriteAllText(Path.Combine(temporary, "CACHEDIR.TAG"),
                CacheDirectoryTagSignature + "\n# This file is a cache directory tag created by FUTO Backups.\n# For information about cache directory tags, see https://bford.info/cachedir/.\n");
        }

        return temporary;
    }

    private Dictionary<string, string> SnapshotEnvironment()
    {
        var variables = new Dictionary<string, string>();
        foreach (var name in Environment.Platform.ResticVariables)
        {
            if (System.Environment.GetEnvironmentVariable(name) is { } value)
            {
                variables[name] = value;
            }
        }

        variables["TMPDIR"] = SnapshotTemporaryDirectory;
        return variables;
    }

    private PathStyle Style => Environment.Platform.PathStyle;

    internal IDisposable Claim(ISupportLogSink? support = null, Throttle? throttle = null)
    {
        lock (gate)
        {
            if (running) throw new EngineException(EngineError.Busy);
            running = true;
            this.support = support;
            liveThrottle = throttle ?? Throttle.Unthrottled;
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
        var repositoryConfig = await RepositoryConfigAsync(server, repositoryId, accessToken, cancellation);
        var proxy = await Environment.ProxyLauncher.StartAsync(server.ApiRoot, config.Throttle, cancellation);
        try
        {
            var connections = ResolvedConnections(config, repositoryConfig, Environment.ProcessorCount);
            var isFutoRestic = await IsFutoResticAsync();
            var context = new ResticContext(
                ResticProxyUrls.Repository(proxy.Address, repositoryId, accessToken),
                RepositoryKeys.Password(masterKey, repositoryId),
                Environment.CacheDirectory,
                connections,
                Math.Clamp(repositoryConfig.ResticPackSizeMiB, ResticContext.MinPackSizeMiB, ResticContext.MaxPackSizeMiB),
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

    public static int ResolvedConnections(AppConfig config, ServerConfig? server, int processorCount) =>
        config.UploadConnections is { } chosen ? Math.Max(1, chosen)
        : config.UsesS3 ? S3DefaultConnections
        : server is not null && ConnectionsMath.TryEvaluate(server.ConnectionsMath, processorCount, out var connections) ? connections
        : Math.Max(1, processorCount);

    private async Task<ServerConfig> RepositoryConfigAsync(ServerInfo server, string repositoryId, string token, CancellationToken cancellation)
    {
        if (server.Sites.Count > 0 && Environment.Now() - Remembered(server, repositoryId).FetchedAt >= ServerInfoLifetime)
        {
            try
            {
                Remember(server, await Environment.MakeApi(server.ApiRoot, token).ListRepositoriesAsync(cancellation));
            }
            catch (Exception) when (!cancellation.IsCancellationRequested)
            {
            }
        }

        var repository = Remembered(server, repositoryId).Repository;
        return server.ConfigFor(repository?.SiteCode, repository?.StorageClusterCode);
    }

    private IReadOnlyList<RemoteRepository> Remember(ServerInfo server, IReadOnlyList<RemoteRepository> repositories)
    {
        var now = Environment.Now();
        lock (gate)
        {
            foreach (var repository in repositories)
            {
                repositoryCache[(server.ApiRoot, repository.Id)] = (repository, now);
            }
        }

        return repositories;
    }

    private (RemoteRepository? Repository, DateTimeOffset FetchedAt) Remembered(ServerInfo server, string repositoryId)
    {
        lock (gate)
        {
            return repositoryCache.GetValueOrDefault((server.ApiRoot, repositoryId));
        }
    }
}

internal sealed class BackingUpActivity(Throttle throttle, bool measuresUpload = true)
{
    private readonly Lock gate = new();
    private readonly UploadSpeedMeter meter = new(throttle);
    private readonly TimeLeftEstimate estimate = new();
    private BackupProgress? progress;

    public Throttle? Limit
    {
        get
        {
            lock (gate)
            {
                return meter.Limit;
            }
        }

        set
        {
            lock (gate)
            {
                meter.Limit = value;
            }
        }
    }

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
    private bool readData;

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

    public bool ReadData
    {
        get
        {
            lock (gate)
            {
                return readData;
            }
        }
    }

    public void Record(ResticMessage message)
    {
        lock (gate)
        {
            switch (message)
            {
                case ResticMessage.Status { Progress: { FilesDone: > 0 } or { BytesDone: > 0 } }:
                    readData = true;
                    break;
                case ResticMessage.Summary value:
                    summary = value.Value;
                    readData = true;
                    break;
                case ResticMessage.Error error:
                    lastError = error.Message;
                    break;
            }
        }
    }
}
