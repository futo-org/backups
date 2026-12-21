using System.Runtime.ExceptionServices;
using System.Text;

using FutoBackups.Linux.Platform.DBus;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Helper;

public sealed class SnapshotHelper(DBusConnection system, TimeSpan? callTimeout = null)
{
    public const string BusName = "org.futo.Backups.Helper1";
    public const string ObjectPath = "/org/futo/Backups/Helper1";
    public const string Interface = "org.futo.Backups.Helper1";
    public const string JobInterface = "org.futo.Backups.Helper1.Job";
    public const string JobPathPrefix = "/org/futo/Backups/Helper1/Job";
    public const string AccessDeniedError = ErrorPrefix + "AccessDenied";
    public const string InvalidArgsError = ErrorPrefix + "InvalidArgs";
    public const string BusyError = ErrorPrefix + "Busy";
    public const string UnsupportedError = ErrorPrefix + "Unsupported";
    public const string FailedError = ErrorPrefix + "Failed";
    public const string NoAgentError = ErrorPrefix + "NoAgent";
    public const int MaxDirectoriesPerBackup = 64;
    public const int MaxDirectoriesPerProbe = MaxDirectoriesPerBackup;
    public const int MaxArguments = 4096;
    public const int MaxArgumentBytes = 1 << 20;

    private const string ErrorPrefix = "org.futo.Backups.Helper1.Error.";
    private const string NoReplyError = "org.freedesktop.DBus.Error.NoReply";
    private const string TimeoutError = "org.freedesktop.DBus.Error.Timeout";
    private const string TimedOutError = "org.freedesktop.DBus.Error.TimedOut";

    private static readonly TimeSpan DefaultCallTimeout = TimeSpan.FromSeconds(25);
    private static readonly TimeSpan PromptTimeout = TimeSpan.FromMinutes(5);

    private readonly TimeSpan timeout = callTimeout ?? DefaultCallTimeout;

    internal Func<string, SafeFileHandle> OpenDirectory { get; init; } = Descriptors.OpenDirectory;

    internal TimeSpan CancelGrace { get; init; } = TimeSpan.FromSeconds(30);

    public async Task<bool> IsAvailableAsync() => await GetAvailabilityAsync().ConfigureAwait(false) == true;

    public async Task<bool?> GetAvailabilityAsync()
    {
        try
        {
            return await IsPresentAsync(CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            return null;
        }
    }

    public async Task<string?> VersionAsync()
    {
        try
        {
            return await ReadVersionAsync(CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            return null;
        }
    }

    internal Task<bool> IsPresentAsync(CancellationToken cancellation) => HasServiceAsync(BusName, cancellation);

    internal Task<bool> HasPolkitAsync(CancellationToken cancellation) => HasServiceAsync("org.freedesktop.PolicyKit1", cancellation);

    private async Task<bool> HasServiceAsync(string name, CancellationToken cancellation)
    {
        if (await Bus.NameHasOwnerAsync(system, name).WaitAsync(timeout, cancellation).ConfigureAwait(false)) return true;
        var activatable = await system.ListActivatableServicesAsync().WaitAsync(timeout, cancellation).ConfigureAwait(false);
        return activatable.Contains(name);
    }

    internal async Task<string?> ReadVersionAsync(CancellationToken cancellation)
    {
        var version = await Bus.GetPropertyAsync(system, BusName, ObjectPath, Interface, "Version").WaitAsync(timeout, cancellation).ConfigureAwait(false);
        return version.Type == VariantValueType.String ? version.GetString() : null;
    }

    public Task<string[]> RecentLogAsync(CancellationToken cancellation) =>
        CallAsync(Call(BusName, ObjectPath, Interface, "RecentLog", null, MessageFlags.None, null),
            static (message, _) => message.GetBodyReader().ReadArrayOfString(), timeout, cancellation);

    public async Task<uint?> ProtocolAsync(CancellationToken cancellation = default)
    {
        try
        {
            var protocol = await CallAsync(Bus.PropertyGet(system, BusName, ObjectPath, Interface, "Protocol"), static (message, _) =>
                message.Signature.IsEmpty ? (VariantValue?)null : message.GetBodyReader().ReadVariantValue(), timeout, cancellation).ConfigureAwait(false);
            return protocol switch
            {
                { Type: VariantValueType.UInt32 } value => value.GetUInt32(),
                _ => throw new SnapshotHelperUnavailableException(null, "The snapshot helper returned an invalid Protocol value"),
            };
        }
        catch (SnapshotHelperUnavailableException error) when (error.ErrorName == "org.freedesktop.DBus.Error.UnknownProperty" ||
            (error.ErrorName == "org.freedesktop.DBus.Error.InvalidArgs" &&
             (error.Message.Contains("unknown property", StringComparison.OrdinalIgnoreCase) ||
              error.Message.Contains("no such property", StringComparison.OrdinalIgnoreCase))))
        {
            return null;
        }
    }

    public Task<IReadOnlyList<FolderProbe>> ProbeAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
    {
        ArgumentNullException.ThrowIfNull(folders);
        var probing = Task.Run(() => ProbeOpenedAsync(folders, "Probe", cancellation, cancellation), CancellationToken.None);
        Observe(probing);
        return probing.WaitAsync(cancellation);
    }

    internal Task<IReadOnlyList<FolderProbe>> ProbeDiagnosticsAsync(IReadOnlyList<string> folders, CancellationToken cancellation) =>
        ProbeOpenedAsync(folders, "ProbeDiagnostics", cancellation, CancellationToken.None);

    private async Task<IReadOnlyList<FolderProbe>> ProbeOpenedAsync(IReadOnlyList<string> folders, string method, CancellationToken cancellation, CancellationToken callCancellation)
    {
        var probes = new FolderProbe[folders.Count];
        var canonical = new List<(int Index, string Key)>();
        for (var index = 0; index < folders.Count; index++)
        {
            using var handle = OpenProbeDirectory(index);
            if (handle is not null) canonical.Add((index, CanonicalKey(handle, folders[index])));
        }

        foreach (var batch in Batches(canonical))
        {
            var opened = new List<(int Index, SafeFileHandle Handle)>();
            try
            {
                foreach (var (index, key) in batch)
                {
                    if (OpenProbeDirectory(index) is not { } handle) continue;
                    opened.Add((index, handle));
                    if (CanonicalKey(handle, folders[index]) != key)
                    {
                        throw new SnapshotHelperUnavailableException(null, $"The chosen folder moved while preparing to probe {folders[index]}");
                    }
                }

                cancellation.ThrowIfCancellationRequested();
                using var channel = Descriptors.OpenFolderChannel(opened.Select(folder => folder.Handle).ToArray(), []);
                var replies = await CallAsync(Probe(method, channel), HelperWire.ReadProbes, timeout, callCancellation).ConfigureAwait(false);
                if (replies.Length != opened.Count) throw new SnapshotHelperUnavailableException(null, $"The snapshot helper answered for {replies.Length} of {opened.Count} folders");
                for (var reply = 0; reply < replies.Length; reply++)
                {
                    probes[opened[reply].Index] = replies[reply];
                }
            }
            finally
            {
                foreach (var (_, handle) in opened)
                {
                    handle.Dispose();
                }
            }
        }

        return probes;

        SafeFileHandle? OpenProbeDirectory(int index)
        {
            cancellation.ThrowIfCancellationRequested();
            try
            {
                return OpenDirectory(folders[index]);
            }
            catch (IOException error)
            {
                probes[index] = FolderProbe.Unopened(folders[index], error.Message);
                return null;
            }
        }
    }

    public async Task<HelperBackup> StartBackupAsync(BackupRequest request, CancellationToken cancellation)
    {
        ArgumentNullException.ThrowIfNull(request);
        cancellation.ThrowIfCancellationRequested();
        if (request.Folders.Count + request.Writable.Count > MaxDirectoriesPerBackup)
        {
            throw new SnapshotHelperUnavailableException(null, $"A snapshot backup takes at most {MaxDirectoriesPerBackup} folders and writable paths together");
        }

        if (request.Arguments.Count > MaxArguments || request.Arguments.Sum(Encoding.UTF8.GetByteCount) > MaxArgumentBytes)
        {
            throw new SnapshotHelperUnavailableException(null, $"A snapshot backup takes at most {MaxArguments} restic arguments of {MaxArgumentBytes} bytes together");
        }

        var watch = new JobWatch(system, timeout);
        BackupOutput? output = null;
        try
        {
            await Translated(watch.WatchFinishedAsync()).ConfigureAwait(false);
            cancellation.ThrowIfCancellationRequested();
            output = new BackupOutput(request.OnStdoutLine, request.OnStderrLine);
            var stdout = output.StdoutWriter;
            var stderr = output.StderrWriter;
            var issuing = Task.Factory.StartNew(() => IssueStart(request, stdout, stderr, cancellation), CancellationToken.None, TaskCreationOptions.DenyChildAttach, TaskScheduler.Default);
            Task<StartedJob> call;
            try
            {
                call = await issuing.WaitAsync(cancellation).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                _ = AbandonStartAsync(issuing, request.Kill);
                throw;
            }
            finally
            {
                output.ReleaseWriters();
            }

            var started = await AwaitStartAsync(call, request.AllowInteractiveAuthorization ? PromptTimeout : timeout, cancellation, request.Kill).ConfigureAwait(false);
            watch.Expect(started);
            try
            {
                await watch.WatchHelperAsync(started.Helper).ConfigureAwait(false);
            }
            catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
            {
                await CancelJobAsync(started).ConfigureAwait(false);
                throw new SnapshotHelperLostException("The snapshot helper started the backup but could not be watched", error);
            }

            return new HelperBackup(started.Job, CompleteAsync(started, watch, output, cancellation, request.Kill), output.Ended);
        }
        catch
        {
            watch.Dispose();
            if (output is not null) await output.CloseAsync(timeout).ConfigureAwait(false);
            throw;
        }
    }

    public async Task<bool> ConfirmOwnerAsync(string reason)
    {
        ArgumentNullException.ThrowIfNull(reason);
        try
        {
            return await CallAsync(ConfirmOwner(reason), static (message, _) => message.GetBodyReader().ReadBool(), PromptTimeout, CancellationToken.None).ConfigureAwait(false);
        }
        catch (SnapshotHelperRefusedException refused) when (refused.ErrorName == AccessDeniedError)
        {
            return false;
        }
    }

    private static string CanonicalKey(SafeFileHandle handle, string path) =>
        (Descriptors.PathOf(handle) ?? path).TrimEnd('/') + "/";

    private static List<(int Index, string Key)[]> Batches(List<(int Index, string Key)> folders)
    {
        var clusters = new List<List<(int Index, string Key)>>();
        string? root = null;
        foreach (var folder in folders.OrderBy(folder => folder.Key, StringComparer.Ordinal))
        {
            var key = folder.Key;
            if (root is null || !key.StartsWith(root, StringComparison.Ordinal))
            {
                clusters.Add([]);
                root = key;
            }

            clusters[^1].Add(folder);
        }

        if (clusters.Any(cluster => cluster.Count > MaxDirectoriesPerProbe))
        {
            throw new SnapshotHelperUnavailableException(null, $"At most {MaxDirectoriesPerProbe} folders that sit inside one another can be probed together");
        }

        var batches = new List<List<(int Index, string Key)>> { new() };
        foreach (var cluster in clusters)
        {
            if (batches[^1].Count + cluster.Count > MaxDirectoriesPerProbe) batches.Add([]);
            batches[^1].AddRange(cluster);
        }

        var sent = batches.Where(batch => batch.Count > 0).Select(batch => batch.OrderBy(folder => folder.Index).ToArray()).ToList();
        return sent.Count > 0 ? sent : [[]];
    }

    private Task<StartedJob> IssueStart(BackupRequest request, SafeFileHandle stdout, SafeFileHandle stderr, CancellationToken cancellation)
    {
        var folders = new List<SafeFileHandle>();
        var writable = new List<SafeFileHandle>();
        try
        {
            foreach (var folder in request.Folders)
            {
                cancellation.ThrowIfCancellationRequested();
                folders.Add(OpenDirectory(folder));
            }

            foreach (var directory in request.Writable)
            {
                cancellation.ThrowIfCancellationRequested();
                writable.Add(OpenDirectory(directory));
            }

            using var channel = Descriptors.OpenFolderChannel(folders, writable);
            cancellation.ThrowIfCancellationRequested();
            return system.CallMethodAsync(StartBackup(request, channel, stdout, stderr), HelperWire.ReadStarted, null);
        }
        finally
        {
            foreach (var handle in folders.Concat(writable))
            {
                handle.Dispose();
            }
        }
    }

    private async Task<StartedJob> AwaitStartAsync(Task<StartedJob> call, TimeSpan bound, CancellationToken cancellation, CancellationToken kill)
    {
        try
        {
            return await call.WaitAsync(bound, cancellation).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            _ = CancelOnceStartedAsync(call, kill);
            throw;
        }
        catch (DBusErrorReplyException error) when (error.ErrorName is not (NoReplyError or TimeoutError or TimedOutError))
        {
            throw Translate(error);
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
            _ = CancelOnceStartedAsync(call, kill);
            throw new SnapshotHelperLostException("The answer to StartBackup was lost, so the backup may have started; it is cancelled if it did", error);
        }
    }

    private static void Observe(Task task) =>
        _ = task.ContinueWith(static faulted => faulted.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);

    private async Task AbandonStartAsync(Task<Task<StartedJob>> issuing, CancellationToken kill)
    {
        try
        {
            await CancelOnceStartedAsync(await issuing.ConfigureAwait(false), kill).ConfigureAwait(false);
        }
        catch (Exception error) when (error is IOException or OperationCanceledException or ObjectDisposedException or DBusExceptionBase)
        {
        }
    }

    private async Task CancelOnceStartedAsync(Task<StartedJob> call, CancellationToken kill)
    {
        try
        {
            var job = await call.ConfigureAwait(false);
            var cancelling = CancelJobAsync(job);
            if (await KilledWithinAsync(CancelGrace, kill).ConfigureAwait(false))
            {
                await CancelJobAsync(job).ConfigureAwait(false);
            }

            await cancelling.ConfigureAwait(false);
        }
        catch (DBusExceptionBase)
        {
        }
    }

    private static async Task<bool> KilledWithinAsync(TimeSpan grace, CancellationToken kill)
    {
        if (!kill.CanBeCanceled) return false;
        try
        {
            await Task.Delay(grace, kill).ConfigureAwait(false);
            return false;
        }
        catch (OperationCanceledException)
        {
            return true;
        }
    }

    private async Task<HelperBackupResult> CompleteAsync(StartedJob job, JobWatch watch, BackupOutput output, CancellationToken cancellation, CancellationToken kill)
    {
        using (watch)
        {
            try
            {
                return await SettleAsync(job, watch, output, cancellation, kill).ConfigureAwait(false);
            }
            finally
            {
                output.Close();
            }
        }
    }

    private async Task<HelperBackupResult> SettleAsync(StartedJob job, JobWatch watch, BackupOutput output, CancellationToken cancellation, CancellationToken kill)
    {
        var stopping = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var killing = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using (cancellation.Register(() => stopping.TrySetResult()).ConfigureAwait(false))
        await using (kill.Register(() => killing.TrySetResult()).ConfigureAwait(false))
        {
            var first = await Task.WhenAny(watch.Finished, stopping.Task, killing.Task, output.Failed).ConfigureAwait(false);
            if (first == watch.Finished)
            {
                if (watch.Finished.IsFaulted) await CancelJobAsync(job).ConfigureAwait(false);
                var result = await watch.Finished.ConfigureAwait(false);
                try
                {
                    await output.Drained.WaitAsync(timeout, CancellationToken.None).ConfigureAwait(false);
                }
                catch (TimeoutException) when (!output.Drained.IsCompleted)
                {
                    throw new TimeoutException("restic's output stayed open after the backup finished");
                }

                return result;
            }

            var cancelling = CancelJobAsync(job);
            var woundDown = Task.WhenAll(watch.Finished, output.Drained);
            var givingUp = Task.Delay(CancelGrace + timeout, CancellationToken.None);
            if (await Task.WhenAny(woundDown, givingUp, killing.Task).ConfigureAwait(false) == killing.Task)
            {
                await CancelJobAsync(job).ConfigureAwait(false);
                await Task.WhenAny(woundDown, givingUp).ConfigureAwait(false);
            }

            await cancelling.ConfigureAwait(false);

            if (output.Failure is { } failure) ExceptionDispatchInfo.Throw(failure);
            if (watch.Finished.IsCompletedSuccessfully && output.Drained.IsCompletedSuccessfully) return await watch.Finished.ConfigureAwait(false);
            throw new OperationCanceledException(cancellation.IsCancellationRequested ? cancellation : kill);
        }
    }

    private async Task CancelJobAsync(StartedJob job)
    {
        try
        {
            await system.CallMethodAsync(Cancel(job)).WaitAsync(timeout).ConfigureAwait(false);
        }
        catch (Exception error) when (error is DBusExceptionBase or TimeoutException)
        {
        }
    }

    private async Task<T> CallAsync<T>(MessageBuffer message, MessageValueReader<T> reader, TimeSpan bound, CancellationToken cancellation) =>
        await Translated(system.CallMethodAsync(message, reader, null).WaitAsync(bound, cancellation)).ConfigureAwait(false);

    private static async Task<T> Translated<T>(Task<T> call)
    {
        try
        {
            return await call.ConfigureAwait(false);
        }
        catch (DBusExceptionBase error)
        {
            throw Translate(error);
        }
        catch (TimeoutException error)
        {
            throw new SnapshotHelperUnavailableException(null, "The snapshot helper did not answer in time", error);
        }
    }

    private static async Task Translated(Task call)
    {
        try
        {
            await call.ConfigureAwait(false);
        }
        catch (DBusExceptionBase error)
        {
            throw Translate(error);
        }
        catch (TimeoutException error)
        {
            throw new SnapshotHelperUnavailableException(null, "The snapshot helper did not answer in time", error);
        }
    }

    private static Exception Translate(DBusExceptionBase error) => error switch
    {
        DBusErrorReplyException { ErrorName: AccessDeniedError or InvalidArgsError or BusyError } reply => new SnapshotHelperRefusedException(reply.ErrorName, reply.ErrorMessage),
        DBusErrorReplyException reply => new SnapshotHelperUnavailableException(reply.ErrorName, reply.ErrorMessage, error),
        _ => new SnapshotHelperUnavailableException(null, error.Message, error),
    };

    private delegate void BodyWriter(ref MessageWriter writer);

    private MessageBuffer Probe(string method, SafeFileHandle channel) =>
        Call(BusName, ObjectPath, Interface, method, "h", MessageFlags.None, (ref MessageWriter writer) => writer.WriteHandle(channel));

    private MessageBuffer StartBackup(BackupRequest request, SafeFileHandle channel, SafeFileHandle stdout, SafeFileHandle stderr) =>
        Call(BusName, ObjectPath, Interface, "StartBackup", "hhhasa{ss}", request.AllowInteractiveAuthorization ? MessageFlags.AllowInteractiveAuthorization : MessageFlags.None, (ref MessageWriter writer) =>
        {
            writer.WriteHandle(channel);
            writer.WriteHandle(stdout);
            writer.WriteHandle(stderr);
            writer.WriteArray(request.Arguments);
            var environment = writer.WriteDictionaryStart();
            foreach (var (name, value) in request.Environment)
            {
                writer.WriteDictionaryEntryStart();
                writer.WriteString(name);
                writer.WriteString(value);
            }

            writer.WriteDictionaryEnd(environment);
        });

    private MessageBuffer ConfirmOwner(string reason) =>
        Call(BusName, ObjectPath, Interface, "ConfirmOwner", "s", MessageFlags.AllowInteractiveAuthorization, (ref MessageWriter writer) => writer.WriteString(reason));

    private MessageBuffer Cancel(StartedJob job) => Call(job.Helper, job.Job, JobInterface, "Cancel", null, MessageFlags.None, null);

    private MessageBuffer Call(string destination, string path, string @interface, string member, string? signature, MessageFlags flags, BodyWriter? body)
    {
        var writer = system.GetMessageWriter();
        try
        {
            writer.WriteMethodCallHeader(destination: destination, path: path, @interface: @interface, member: member, signature: signature, flags: flags);
            body?.Invoke(ref writer);
            return writer.CreateMessage();
        }
        finally
        {
            writer.Dispose();
        }
    }
}
