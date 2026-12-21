using System.Globalization;

using FutoBackups.Core.Engine;

namespace FutoBackups.Linux.Platform.Helper;

public sealed class HelperDiskSnapshots(SnapshotHelper helper, Func<TimeSpan, CancellationToken, Task>? sleep = null) : IDiskSnapshotBackups
{
    public const string KernelTooOld = "kernel-too-old";

    public static readonly IReadOnlyList<TimeSpan> BusyRetries =
        [TimeSpan.FromMilliseconds(250), TimeSpan.FromMilliseconds(500), TimeSpan.FromSeconds(1), .. Enumerable.Repeat(TimeSpan.FromSeconds(2), 12)];

    public const uint MinimumProtocol = 3;

    private const string ServiceUnknownError = "org.freedesktop.DBus.Error.ServiceUnknown";
    private const string NameHasNoOwnerError = "org.freedesktop.DBus.Error.NameHasNoOwner";

    private readonly Func<TimeSpan, CancellationToken, Task> sleep = sleep ?? Task.Delay;

    public int MostDirectories => SnapshotHelper.MaxDirectoriesPerBackup;

    public async Task<IReadOnlyList<DiskSnapshotProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
    {
        ArgumentNullException.ThrowIfNull(folders);
        await EnsureCurrentAsync(cancellation).ConfigureAwait(false);

        var probes = await RetryBusyAsync(token => helper.ProbeAsync(folders, token), cancellation).ConfigureAwait(false);

        if (probes.Any(probe => probe.Reason == KernelTooOld || probe.Nested.Any(unit => unit.Reason == KernelTooOld)))
        {
            throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.Unsupported, "The kernel is too old for disk snapshots");
        }

        return probes.Select((probe, index) => Probe(probe, folders[index])).ToList();
    }

    public async Task<DiskSnapshotRun> BackUpAsync(DiskSnapshotRequest request, CancellationToken cancellation)
    {
        ArgumentNullException.ThrowIfNull(request);
        await EnsureCurrentAsync(cancellation).ConfigureAwait(false);
        var helperRequest = new BackupRequest(request.Folders, request.Writable, request.Arguments, request.Environment, request.OnStdoutLine, request.OnStderrLine) { Kill = request.Kill };
        var backup = await RetryBusyAsync(token => helper.StartBackupAsync(helperRequest, token), cancellation).ConfigureAwait(false);
        var gate = new Lock();
        var settled = false;
        void Settle(bool cleaningUp)
        {
            lock (gate)
            {
                if (settled) return;
                settled = true;
                if (cleaningUp)
                {
                    request.OnCleanupStarted();
                }
            }
        }

        _ = backup.OutputEnded.ContinueWith(_ => Settle(cleaningUp: true), CancellationToken.None, TaskContinuationOptions.OnlyOnRanToCompletion | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        HelperBackupResult result;
        try
        {
            result = await backup.Completion.ConfigureAwait(false);
        }
        catch (Exception error)
        {
            Settle(cleaningUp: false);
            if (error is SnapshotHelperLostException or TimeoutException or IOException) throw new DiskSnapshotBackupLostException(error.Message, error);
            throw;
        }

        Settle(cleaningUp: true);
        return Run(result, request.Folders);
    }

    private async Task EnsureCurrentAsync(CancellationToken cancellation)
    {
        if (!await helper.IsAvailableAsync().WaitAsync(cancellation).ConfigureAwait(false))
        {
            throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperMissing, "The disk snapshot helper is not installed");
        }

        uint? protocol;
        try
        {
            protocol = await helper.ProtocolAsync(cancellation).ConfigureAwait(false);
        }
        catch (SnapshotHelperUnavailableException error)
        {
            throw new DiskSnapshotsUnavailableException(UnavailableCode(error.ErrorName), error.Message, error);
        }
        catch (SnapshotHelperRefusedException error)
        {
            throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, error.Message, error);
        }

        if (protocol is null or < MinimumProtocol)
        {
            throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.HelperOutdated, string.Create(CultureInfo.InvariantCulture, $"The disk snapshot helper uses protocol {protocol?.ToString(CultureInfo.InvariantCulture) ?? "unknown"}, older than {MinimumProtocol}"));
        }
    }

    private async Task<T> RetryBusyAsync<T>(Func<CancellationToken, Task<T>> call, CancellationToken cancellation)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                cancellation.ThrowIfCancellationRequested();
                return await call(cancellation).ConfigureAwait(false);
            }
            catch (SnapshotHelperRefusedException busy) when (busy.ErrorName == SnapshotHelper.BusyError && attempt < BusyRetries.Count)
            {
                await sleep(BusyRetries[attempt], cancellation).ConfigureAwait(false);
            }
            catch (IOException unopened)
            {
                throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, unopened.Message, unopened);
            }
            catch (Exception error) when (Translated(error) is { } translated)
            {
                throw translated;
            }
        }
    }

    private static Exception? Translated(Exception error) => error switch
    {
        SnapshotHelperUnavailableException unavailable => new DiskSnapshotsUnavailableException(UnavailableCode(unavailable.ErrorName), unavailable.Message, unavailable),
        SnapshotHelperRefusedException { ErrorName: SnapshotHelper.AccessDeniedError } denied => new DiskSnapshotsUnavailableException(DiskSnapshotFailures.NotAllowed, denied.Message, denied),
        SnapshotHelperRefusedException refused => new DiskSnapshotBackupRefusedException(refused.Message, refused.ErrorName == SnapshotHelper.BusyError),
        SnapshotHelperLostException lost => new DiskSnapshotBackupLostException(lost.Message, lost),
        _ => null,
    };

    private static string UnavailableCode(string? errorName) => errorName switch
    {
        ServiceUnknownError or NameHasNoOwnerError => DiskSnapshotFailures.HelperMissing,
        _ => DiskSnapshotFailures.CreateFailed,
    };

    private static DiskSnapshotProbe Probe(FolderProbe probe, string folder)
    {
        var spelling = new Spelling(probe.Path, folder);
        return new DiskSnapshotProbe(
            new DiskSnapshotUnit(folder, probe.Filesystem, probe.Snapshot ? DiskSnapshotSource.Snapshot : DiskSnapshotSource.Live, probe.Reason, probe.Detail),
            probe.Nested.Select(unit => new DiskSnapshotUnit(spelling.Of(unit.Path) ?? unit.Path, unit.Filesystem, Source(unit.Source), unit.Reason, unit.Detail)).ToList());
    }

    private static DiskSnapshotRun Run(HelperBackupResult result, IReadOnlyList<string> folders)
    {
        var top = result.Folders.Where(outcome => !outcome.Nested).ToList();
        var spellings = top.Zip(folders, (outcome, folder) => new Spelling(outcome.Path, folder)).OrderByDescending(spelling => spelling.Real.Length).ToList();
        string Spelled(string path) => spellings.Select(spelling => spelling.Of(path)).FirstOrDefault(spelled => spelled is not null) ?? path;
        return new DiskSnapshotRun(
            result.ExitCode,
            top.Select((outcome, index) => Unit(outcome, index < folders.Count ? folders[index] : outcome.Path)).ToList(),
            result.Folders.Where(outcome => outcome.Nested).Select(outcome => Unit(outcome, Spelled(outcome.Path))).ToList())
        {
            CleanupPending = result.Cleanup?.Status == "pending-retry",
        };
    }

    private static DiskSnapshotUnit Unit(FolderOutcome outcome, string path) => new(path, outcome.Filesystem, Source(outcome.Source), outcome.Reason, outcome.Detail);

    private static DiskSnapshotSource Source(string source) => source switch
    {
        "snapshot" => DiskSnapshotSource.Snapshot,
        "skipped" => DiskSnapshotSource.Skipped,
        _ => DiskSnapshotSource.Live,
    };

    private sealed record Spelling(string Real, string Folder)
    {
        public string? Of(string path)
        {
            if (Real.Length == 0) return null;
            var real = Real.TrimEnd('/');
            if (path == Real || path == real) return Folder;
            return path.StartsWith(real + "/", StringComparison.Ordinal) ? Folder.TrimEnd('/') + path[real.Length..] : null;
        }
    }
}
