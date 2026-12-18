using System.Buffers.Binary;
using System.Runtime.InteropServices;

using Microsoft.Win32.SafeHandles;

namespace FutoBackups.Linux.Platform.Helper;

internal static partial class Descriptors
{
    private const int PathOnly = 0x200000;
    private const int CloseOnExec = 0x80000;
    private const short Readable = 0x1;
    private const int Interrupted = 4;
    private const int Unix = 1;
    private const int Stream = 1;
    private const int ShutRead = 0;
    private const int ShutWrite = 1;
    private const int SocketLevel = 1;
    private const int Rights = 1;
    private const int DontWait = 0x40;
    private const int NoSignal = 0x4000;

    private static readonly int DirectoryOnly = RuntimeInformation.ProcessArchitecture is Architecture.Arm64 or Architecture.Arm ? 0x4000 : 0x10000;

    public static SafeFileHandle OpenDirectory(string path)
    {
        var fd = Open(path, PathOnly | DirectoryOnly | CloseOnExec);
        if (fd < 0) throw new IOException($"{path}: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
        return new SafeFileHandle(fd, ownsHandle: true);
    }

    public static string? PathOf(SafeFileHandle handle)
    {
        try
        {
            return new FileInfo($"/proc/self/fd/{handle.DangerousGetHandle()}").LinkTarget;
        }
        catch (IOException)
        {
            return null;
        }
    }

    private static unsafe (SafeFileHandle First, SafeFileHandle Second) OpenSocketPair()
    {
        var sockets = stackalloc int[2];
        if (SocketPair(Unix, Stream | CloseOnExec, 0, sockets) != 0) throw new IOException($"socketpair: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
        return (new SafeFileHandle(sockets[0], ownsHandle: true), new SafeFileHandle(sockets[1], ownsHandle: true));
    }

    public static (SafeFileHandle Read, SafeFileHandle Write) OpenOutputChannel()
    {
        var (reader, writer) = OpenSocketPair();
        try
        {
            if (Shutdown(reader, ShutWrite) != 0 || Shutdown(writer, ShutRead) != 0)
            {
                throw new IOException($"shutdown: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
            }

            return (reader, writer);
        }
        catch
        {
            reader.Dispose();
            writer.Dispose();
            throw;
        }
    }

    public static SafeFileHandle OpenFolderChannel(IReadOnlyList<SafeFileHandle> folders, IReadOnlyList<SafeFileHandle> writable)
    {
        var (sender, receiver) = OpenSocketPair();
        try
        {
            using (sender) SendDirectories(sender, folders, writable);
            return receiver;
        }
        catch
        {
            receiver.Dispose();
            throw;
        }
    }

    private static unsafe void SendDirectories(SafeFileHandle sender, IReadOnlyList<SafeFileHandle> folders, IReadOnlyList<SafeFileHandle> writable)
    {
        const int headerLength = 4;
        var header = stackalloc byte[headerLength];
        BinaryPrimitives.WriteUInt16LittleEndian(new Span<byte>(header, 2), (ushort)folders.Count);
        BinaryPrimitives.WriteUInt16LittleEndian(new Span<byte>(header + 2, 2), (ushort)writable.Count);

        var vector = new IoVector { Base = header, Length = headerLength };
        var message = new SocketMessage { Vector = &vector, VectorCount = 1 };
        var count = folders.Count + writable.Count;
        var controlLength = sizeof(ControlMessage) + count * sizeof(int);
        var control = stackalloc nuint[(controlLength + sizeof(nuint) - 1) / sizeof(nuint)];
        if (count != 0)
        {
            *(ControlMessage*)control = new ControlMessage { Length = (nuint)controlLength, Level = SocketLevel, Type = Rights };
            var descriptors = (int*)((ControlMessage*)control + 1);
            foreach (var folder in folders)
            {
                *descriptors++ = (int)folder.DangerousGetHandle();
            }

            foreach (var path in writable)
            {
                *descriptors++ = (int)path.DangerousGetHandle();
            }

            message.Control = control;
            message.ControlLength = (nuint)controlLength;
        }

        nint sent;
        int error;
        do
        {
            sent = SendMessage(sender, &message, DontWait | NoSignal);
            error = Marshal.GetLastPInvokeError();
        }
        while (sent < 0 && error == Interrupted);

        GC.KeepAlive(folders);
        GC.KeepAlive(writable);
        if (sent < 0) throw new IOException($"sendmsg: {Marshal.GetPInvokeErrorMessage(error)}");
        if (sent != headerLength) throw new IOException("The folder channel header was only partially sent");
    }

    [StructLayout(LayoutKind.Sequential)]
    internal unsafe struct IoVector
    {
        public void* Base;
        public nuint Length;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal unsafe struct SocketMessage
    {
        public void* Name;
        public uint NameLength;
        public IoVector* Vector;
        public nuint VectorCount;
        public void* Control;
        public nuint ControlLength;
        public int Flags;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct ControlMessage
    {
        public nuint Length;
        public int Level;
        public int Type;
    }

    public static unsafe bool WaitReadable(SafeFileHandle handle, int milliseconds)
    {
        var added = false;
        handle.DangerousAddRef(ref added);
        try
        {
            var descriptor = new PollDescriptor { Fd = (int)handle.DangerousGetHandle(), Events = Readable };
            var ready = Poll(&descriptor, 1, milliseconds);
            if (ready >= 0) return ready > 0;
            var error = Marshal.GetLastPInvokeError();
            if (error == Interrupted) return false;
            throw new IOException($"poll: {Marshal.GetPInvokeErrorMessage(error)}");
        }
        finally
        {
            if (added) handle.DangerousRelease();
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PollDescriptor
    {
        public int Fd;
        public short Events;
        public short Returned;
    }

    [LibraryImport("libc", EntryPoint = "open", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int Open(string path, int flags);

    [LibraryImport("libc", EntryPoint = "shutdown", SetLastError = true)]
    private static partial int Shutdown(SafeFileHandle socket, int how);

    [LibraryImport("libc", EntryPoint = "socketpair", SetLastError = true)]
    private static unsafe partial int SocketPair(int domain, int type, int protocol, int* fds);

    [LibraryImport("libc", EntryPoint = "sendmsg", SetLastError = true)]
    private static unsafe partial nint SendMessage(SafeFileHandle socket, SocketMessage* message, int flags);

    [LibraryImport("libc", EntryPoint = "poll", SetLastError = true)]
    private static unsafe partial int Poll(PollDescriptor* descriptors, nuint count, int timeout);
}
