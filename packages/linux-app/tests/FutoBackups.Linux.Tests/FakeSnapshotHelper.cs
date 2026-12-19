using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;

using FutoBackups.Linux.Platform.Helper;

using Microsoft.Win32.SafeHandles;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public enum FinishTiming
{
    AfterReply,
    BeforeReply,
    OnCancel,
    WhenReleased,
    WindDownWhenReleased,
    CleanUpWhenReleased,
}

public sealed record ReceivedDirectory(string Path, int Flags);

public sealed partial class FakeSnapshotHelper : IPathMethodHandler
{
    public const string JobPath = SnapshotHelper.JobPathPrefix + "/1";
    public const string InterruptedLine = "signal interrupt received, cleaning up";

    private readonly Lock gate = new();
    private readonly TaskCompletionSource cancelled = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource held = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly List<MethodContext> heldProtocolReads = [];
    private MethodContext? heldStart;
    private SafeFileHandle? stdout;
    private SafeFileHandle? stderr;
    private string? caller;
    private DBusConnection? served;

    public string Path => SnapshotHelper.ObjectPath;

    public bool HandlesChildPaths => true;

    public string Version { get; init; } = "0.1.0";

    public uint? Protocol { get; init; } = 3;

    public string? ProtocolVariant { get; init; }

    public (string Name, string Message)? ProtocolError { get; init; }

    public bool HoldProtocolGet { get; init; }

    public bool EmptyProtocolReply { get; init; }

    public IReadOnlyList<FolderProbe> ProbeRows { get; init; } = [];

    public string? ProbeError { get; init; }
    public string[] RecentLog { get; init; } = [];

    public int BusyProbes { get; init; }

    public int ProbeCalls { get; private set; }

    public string? StartError { get; init; }

    public int BusyStarts { get; init; }

    public int StartCalls { get; private set; }

    public FinishTiming Timing { get; init; } = FinishTiming.AfterReply;

    public IReadOnlyList<string> StdoutLines { get; init; } = [];

    public IReadOnlyList<string> StderrLines { get; init; } = [];

    public int ExitCode { get; init; }

    public IReadOnlyList<FolderOutcome> Outcomes { get; init; } = [];

    public IReadOnlyList<HelperCleanupUnit> PendingCleanup { get; init; } = [];

    public bool Confirms { get; init; }

    public string? ConfirmError { get; init; }

    public bool KnowsConfirmOwner { get; init; } = true;

    public List<ReceivedDirectory> Probed { get; } = [];

    public List<ReceivedDirectory> Folders { get; } = [];

    public List<ReceivedDirectory> Writable { get; } = [];

    public List<string> Arguments { get; } = [];

    public Dictionary<string, string> Environment { get; } = [];

    public MessageFlags StartFlags { get; private set; }

    public (string? Signature, int Count) ProbeMessage { get; private set; }

    public string? StartSignature { get; private set; }

    public int StartDescriptors { get; private set; }

    public string? StdoutTarget { get; private set; }

    public string? StderrTarget { get; private set; }

    public int Cancels { get; private set; }

    public Task Cancelled => cancelled.Task;

    public Task Held => held.Task;

    public List<IReadOnlyList<string>> ProbeBatches { get; } = [];

    public List<string> ConfirmReasons { get; } = [];

    public Task ServeAsync(DBusConnection connection) => Task.Run(async () =>
    {
        served = connection;
        connection.AddMethodHandler(this);
        await connection.RequestNameAsync(SnapshotHelper.BusName, RequestNameOptions.Default).ConfigureAwait(false);
    });

    public void FinishNow()
    {
        lock (gate)
        {
            Finish(served!);
        }
    }

    public void ReleaseReply()
    {
        lock (gate)
        {
            Reply(heldStart!, "o", (ref MessageWriter writer) => writer.WriteObjectPath(JobPath));
            heldStart!.Dispose();
        }
    }

    public bool ReaderClosedStdout()
    {
        lock (gate)
        {
            try
            {
                Write(stdout!, ["still writing"]);
                return false;
            }
            catch (IOException)
            {
                return true;
            }
        }
    }

    public void CloseOutputs()
    {
        lock (gate)
        {
            stdout?.Dispose();
            stderr?.Dispose();
        }
    }

    public void ReleaseProtocolReads()
    {
        lock (gate)
        {
            foreach (var context in heldProtocolReads)
            {
                context.Dispose();
            }

            heldProtocolReads.Clear();
        }
    }

    public ValueTask HandleMethodAsync(MethodContext context)
    {
        try
        {
            Handle(context);
        }
        catch (Exception error) when (error is not OutOfMemoryException)
        {
            context.ReplyError("org.futo.Tests.Failed", error.ToString());
        }

        return ValueTask.CompletedTask;
    }

    private void Handle(MethodContext context)
    {
        var request = context.Request;
        switch (request.MemberAsString)
        {
            case "Get" when request.InterfaceAsString == "org.freedesktop.DBus.Properties":
                GetProperty(context);
                break;
            case "Probe" when ++ProbeCalls <= BusyProbes:
                context.ReplyError(SnapshotHelper.BusyError, "busy in the fake");
                break;
            case "Probe":
            case "ProbeDiagnostics":
                {
                    var reader = request.GetBodyReader();
                    ProbeMessage = (request.SignatureAsString, request.UnixFdCount);
                    var (directories, folderCount) = ReadDirectories(ref reader);
                    if (folderCount != directories.Count) throw new IOException("A probe supplied writable paths");
                    var folders = directories;
                    var first = Probed.Count;
                    ProbeBatches.Add(folders.Select(folder => folder.Path).ToArray());
                    Probed.AddRange(folders);
                    if (ProbeError is { } probeError)
                    {
                        context.ReplyError(probeError, "refused by the fake");
                        break;
                    }

                    Reply(context, "aa{sv}", (ref MessageWriter writer) => WriteProbes(ref writer, folders.Select((folder, index) => ProbeRow(first + index) with { Path = folder.Path }).ToArray()));
                    break;
                }

            case "RecentLog":
                Reply(context, "as", (ref MessageWriter writer) => writer.WriteArray(RecentLog));
                break;
            case "StartBackup":
                StartBackup(context);
                break;
            case "Cancel" when request.PathAsString == JobPath:
                Cancels++;
                Reply(context, null, null);
                cancelled.TrySetResult();
                lock (gate)
                {
                    if (Timing is FinishTiming.OnCancel or FinishTiming.WindDownWhenReleased && stderr is not null)
                    {
                        Write(stderr, [InterruptedLine]);
                        if (Timing == FinishTiming.OnCancel) Finish(context.Connection);
                    }
                }

                break;
            case "ConfirmOwner" when !KnowsConfirmOwner:
                context.ReplyUnknownMethodError();
                break;
            case "ConfirmOwner":
                ConfirmReasons.Add(request.GetBodyReader().ReadString());
                if (ConfirmError is { } error)
                {
                    context.ReplyError(error, "refused by the fake");
                }
                else
                {
                    Reply(context, "b", (ref MessageWriter writer) => writer.WriteBool(Confirms));
                }

                break;
            default:
                context.ReplyUnknownMethodError();
                break;
        }
    }

    private void StartBackup(MethodContext context)
    {
        var request = context.Request;
        var reader = request.GetBodyReader();
        var (directories, folderCount) = ReadDirectories(ref reader);
        Folders.AddRange(directories.Take(folderCount));
        Writable.AddRange(directories.Skip(folderCount));
        var output = reader.ReadHandle<SafeFileHandle>();
        var errors = reader.ReadHandle<SafeFileHandle>();
        StdoutTarget = Descriptors.PathOf(output);
        StderrTarget = Descriptors.PathOf(errors);
        Arguments.AddRange(reader.ReadArrayOfString());
        var environment = reader.ReadDictionaryStart();
        while (reader.HasNext(environment))
        {
            Environment[reader.ReadString()] = reader.ReadString();
        }

        StartFlags = request.MessageFlags;
        StartDescriptors = request.UnixFdCount;
        StartSignature = request.SignatureAsString;
        if (++StartCalls <= BusyStarts)
        {
            output.Dispose();
            errors.Dispose();
            context.ReplyError(SnapshotHelper.BusyError, "busy in the fake");
            return;
        }

        if (StartError is { } error)
        {
            output.Dispose();
            errors.Dispose();
            context.ReplyError(error, "refused by the fake");
            return;
        }

        lock (gate)
        {
            caller = request.SenderAsString;
            stdout = output;
            stderr = errors;
            if (Timing == FinishTiming.WhenReleased)
            {
                WriteLines(output, errors);
                context.DisposesAsynchronously = true;
                heldStart = context;
                held.TrySetResult();
                return;
            }
        }

        if (Timing == FinishTiming.BeforeReply)
        {
            WriteLines(output, errors);
            FinishNow();
        }

        Reply(context, "o", (ref MessageWriter writer) => writer.WriteObjectPath(JobPath));
        if (Timing != FinishTiming.BeforeReply)
        {
            WriteLines(output, errors);
        }

        if (Timing == FinishTiming.AfterReply)
        {
            FinishNow();
        }
        else if (Timing == FinishTiming.CleanUpWhenReleased)
        {
            CloseOutputs();
        }
    }

    private FolderProbe ProbeRow(int index) =>
        index < ProbeRows.Count ? ProbeRows[index] : new FolderProbe(string.Empty, "ext4", "none", false, "no-snapshots", string.Empty, []);

    private void WriteLines(SafeFileHandle output, SafeFileHandle errors)
    {
        Write(output, StdoutLines);
        Write(errors, StderrLines);
    }

    private void Finish(DBusConnection connection)
    {
        stdout?.Dispose();
        stderr?.Dispose();
        if (Protocol is >= 3)
        {
            SendCleanup(connection, caller!, PendingCleanup);
        }

        SendFinished(connection, caller!, ExitCode, Outcomes);
    }

    public static void SendFinished(DBusConnection connection, string destination, int exitCode, IReadOnlyList<FolderOutcome> outcomes)
    {
        var writer = connection.GetMessageWriter();
        try
        {
            writer.WriteSignalHeader(destination, JobPath, SnapshotHelper.JobInterface, "Finished", "iaa{sv}");
            writer.WriteInt32(exitCode);
            WriteOutcomes(ref writer, outcomes);
            connection.TrySendMessage(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static void SendCleanup(DBusConnection connection, string destination, IReadOnlyList<HelperCleanupUnit> pending)
    {
        var writer = connection.GetMessageWriter();
        try
        {
            writer.WriteSignalHeader(destination, JobPath, SnapshotHelper.JobInterface, "Cleanup", "a{sv}");
            WriteCleanup(ref writer, pending);
            connection.TrySendMessage(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static void Write(SafeFileHandle output, IReadOnlyList<string> lines)
    {
        foreach (var line in lines)
        {
            RandomAccess.Write(output, Encoding.UTF8.GetBytes(line + "\n"), 0);
        }
    }

    private void GetProperty(MethodContext context)
    {
        var reader = context.Request.GetBodyReader();
        if (reader.ReadString() == SnapshotHelper.Interface)
        {
            switch (reader.ReadString())
            {
                case "Version":
                    Reply(context, "v", (ref MessageWriter writer) => writer.WriteVariantString(Version));
                    return;
                case "Protocol" when HoldProtocolGet:
                    lock (gate)
                    {
                        context.DisposesAsynchronously = true;
                        heldProtocolReads.Add(context);
                    }

                    return;
                case "Protocol" when ProtocolError is { } error:
                    context.ReplyError(error.Name, error.Message);
                    return;
                case "Protocol" when EmptyProtocolReply:
                    Reply(context, null, null);
                    return;
                case "Protocol" when ProtocolVariant is { } variant:
                    Reply(context, "v", (ref MessageWriter writer) => writer.WriteVariantString(variant));
                    return;
                case "Protocol" when Protocol is uint protocol:
                    Reply(context, "v", (ref MessageWriter writer) => writer.WriteVariantUInt32(protocol));
                    return;
            }
        }

        context.ReplyError("org.freedesktop.DBus.Error.UnknownProperty", "Unknown helper property");
    }

    private static unsafe (List<ReceivedDirectory> Directories, int FolderCount) ReadDirectories(ref Reader reader)
    {
        const int closeOnExec = 0x40000000;
        const int dontWait = 0x40;
        using var channel = reader.ReadHandle<SafeFileHandle>();
        var bytes = stackalloc byte[5];
        var data = new Descriptors.IoVector { Base = bytes, Length = 5 };
        var control = stackalloc nuint[128];
        var message = new Descriptors.SocketMessage
        {
            Vector = &data,
            VectorCount = 1,
            Control = control,
            ControlLength = (nuint)(128 * sizeof(nuint)),
        };

        var length = ReceiveMessage(channel, &message, closeOnExec | dontWait);
        if (length < 0) throw new IOException($"recvmsg: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
        var handles = new List<SafeFileHandle>();
        try
        {
            if (message.ControlLength != 0)
            {
                var rights = (Descriptors.ControlMessage*)control;
                if (rights->Level != 1 || rights->Type != 1) throw new IOException("Expected SCM_RIGHTS");
                var descriptors = new Span<int>(rights + 1, (int)(rights->Length - (nuint)sizeof(Descriptors.ControlMessage)) / sizeof(int));
                foreach (var fd in descriptors)
                {
                    handles.Add(new SafeFileHandle(fd, ownsHandle: true));
                }
            }

            if (length != 4 || (message.Flags & ~closeOnExec) != 0) throw new IOException("Invalid folder channel frame");
            var folders = BinaryPrimitives.ReadUInt16LittleEndian(new ReadOnlySpan<byte>(bytes, 2));
            var writable = BinaryPrimitives.ReadUInt16LittleEndian(new ReadOnlySpan<byte>(bytes + 2, 2));
            if (handles.Count != folders + writable) throw new IOException("Incorrect count in the folder channel frame");
            message.Control = null;
            message.ControlLength = 0;
            if (ReceiveMessage(channel, &message, dontWait) != 0) throw new IOException("Expected EOF after the folder channel frame");

            return (handles.Select(ReadDirectory).ToList(), folders);
        }
        finally
        {
            foreach (var handle in handles)
            {
                handle.Dispose();
            }
        }
    }

    private static ReceivedDirectory ReadDirectory(SafeFileHandle handle)
    {
        var fd = handle.DangerousGetHandle().ToInt32();
        var target = new FileInfo($"/proc/self/fd/{fd}").LinkTarget ?? string.Empty;
        return new ReceivedDirectory(target, DescriptorFlags(handle));
    }

    internal static int DescriptorFlags(SafeFileHandle handle)
    {
        var fd = handle.DangerousGetHandle().ToInt32();
        var flags = File.ReadLines($"/proc/self/fdinfo/{fd}").First(line => line.StartsWith("flags:", StringComparison.Ordinal))["flags:".Length..].Trim();
        return Convert.ToInt32(flags, 8);
    }

    [LibraryImport("libc", EntryPoint = "recvmsg", SetLastError = true)]
    private static unsafe partial nint ReceiveMessage(SafeFileHandle socket, Descriptors.SocketMessage* message, int flags);

    private static void WriteProbes(ref MessageWriter writer, IReadOnlyList<FolderProbe> probes)
    {
        var array = writer.WriteArrayStart(DBusType.Array);
        foreach (var probe in probes)
        {
            var entry = writer.WriteDictionaryStart();
            Entry(ref writer, "path", probe.Path);
            Entry(ref writer, "filesystem", probe.Filesystem);
            Entry(ref writer, "method", probe.Method);
            Entry(ref writer, "snapshot", probe.Snapshot);
            Entry(ref writer, "reason", probe.Reason);
            Entry(ref writer, "detail", probe.Detail);
            writer.WriteDictionaryEntryStart();
            writer.WriteString("nested");
            writer.WriteSignature("aa{sv}");
            var nested = writer.WriteArrayStart(DBusType.Array);
            foreach (var unit in probe.Nested)
            {
                var unitEntry = writer.WriteDictionaryStart();
                Entry(ref writer, "path", unit.Path);
                Entry(ref writer, "filesystem", unit.Filesystem);
                Entry(ref writer, "method", unit.Method);
                Entry(ref writer, "snapshot", unit.Snapshot);
                Entry(ref writer, "source", unit.Source);
                Entry(ref writer, "reason", unit.Reason);
                Entry(ref writer, "detail", unit.Detail);
                writer.WriteDictionaryEnd(unitEntry);
            }

            writer.WriteArrayEnd(nested);
            writer.WriteDictionaryEnd(entry);
        }

        writer.WriteArrayEnd(array);
    }

    private static void WriteOutcomes(ref MessageWriter writer, IReadOnlyList<FolderOutcome> outcomes)
    {
        var array = writer.WriteArrayStart(DBusType.Array);
        foreach (var outcome in outcomes)
        {
            var entry = writer.WriteDictionaryStart();
            Entry(ref writer, "path", outcome.Path);
            Entry(ref writer, "source", outcome.Source);
            Entry(ref writer, "reason", outcome.Reason);
            Entry(ref writer, "filesystem", outcome.Filesystem);
            Entry(ref writer, "detail", outcome.Detail);
            Entry(ref writer, "nested", outcome.Nested);
            writer.WriteDictionaryEnd(entry);
        }

        writer.WriteArrayEnd(array);
    }

    private static void WriteCleanup(ref MessageWriter writer, IReadOnlyList<HelperCleanupUnit> pending)
    {
        var entry = writer.WriteDictionaryStart();
        Entry(ref writer, "status", pending.Count == 0 ? "removed" : "pending-retry");
        writer.WriteDictionaryEntryStart();
        writer.WriteString("units");
        writer.WriteSignature("aa{sv}");
        var units = writer.WriteArrayStart(DBusType.Array);
        foreach (var unit in pending)
        {
            var unitEntry = writer.WriteDictionaryStart();
            Entry(ref writer, "path", unit.Path);
            Entry(ref writer, "reason", unit.Reason);
            writer.WriteDictionaryEnd(unitEntry);
        }

        writer.WriteArrayEnd(units);
        writer.WriteDictionaryEnd(entry);
    }

    private static void Entry(ref MessageWriter writer, string key, string value)
    {
        writer.WriteDictionaryEntryStart();
        writer.WriteString(key);
        writer.WriteVariantString(value);
    }

    private static void Entry(ref MessageWriter writer, string key, bool value)
    {
        writer.WriteDictionaryEntryStart();
        writer.WriteString(key);
        writer.WriteVariantBool(value);
    }

    private delegate void BodyWriter(ref MessageWriter writer);

    private static void Reply(MethodContext context, string? signature, BodyWriter? body)
    {
        var writer = context.CreateReplyWriter(signature);
        try
        {
            body?.Invoke(ref writer);
            context.Reply(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }
}
