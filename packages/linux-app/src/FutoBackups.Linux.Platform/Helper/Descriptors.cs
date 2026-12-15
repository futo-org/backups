using System.Runtime.InteropServices;

using Microsoft.Win32.SafeHandles;

namespace FutoBackups.Linux.Platform.Helper;

internal static partial class Descriptors
{
    private const int PathOnly = 0x200000;
    private const int CloseOnExec = 0x80000;
    private const short Readable = 0x1;
    private const int Interrupted = 4;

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

    public static unsafe (SafeFileHandle Read, SafeFileHandle Write) CreatePipe()
    {
        var fds = stackalloc int[2];
        if (Pipe2(fds, CloseOnExec) != 0) throw new IOException($"pipe2: {Marshal.GetPInvokeErrorMessage(Marshal.GetLastPInvokeError())}");
        return (new SafeFileHandle(fds[0], ownsHandle: true), new SafeFileHandle(fds[1], ownsHandle: true));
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

    [LibraryImport("libc", EntryPoint = "pipe2", SetLastError = true)]
    private static unsafe partial int Pipe2(int* fds, int flags);

    [LibraryImport("libc", EntryPoint = "poll", SetLastError = true)]
    private static unsafe partial int Poll(PollDescriptor* descriptors, nuint count, int timeout);
}
