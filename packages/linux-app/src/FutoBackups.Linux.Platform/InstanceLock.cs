using System.Runtime.InteropServices;

using Microsoft.Win32.SafeHandles;

namespace FutoBackups.Linux.Platform;

public sealed partial class InstanceLock : IDisposable
{
    public const string FileName = "instance.lock";

    private const int ReadWrite = 0x2;
    private const int Create = 0x40;
    private const int CloseOnExec = 0x80000;
    private const int Exclusive = 0x2;
    private const int NonBlocking = 0x4;
    private const int WouldBlock = 11;
    private const UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    private static readonly int NoFollow = RuntimeInformation.ProcessArchitecture is Architecture.Arm64 or Architecture.Arm ? 0x8000 : 0x20000;

    private readonly SafeFileHandle handle;

    private InstanceLock(SafeFileHandle handle) => this.handle = handle;

    public static InstanceLock? TryAcquire(string directory)
    {
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, FileName);
        var descriptor = Open(path, ReadWrite | Create | CloseOnExec | NoFollow, (int)OwnerOnly);
        if (descriptor < 0) throw Failure(path, Marshal.GetLastPInvokeError());
        var handle = new SafeFileHandle(descriptor, ownsHandle: true);
        try
        {
            File.SetUnixFileMode(handle, OwnerOnly);
            if (Lock(descriptor, Exclusive | NonBlocking) == 0) return new InstanceLock(handle);
            var error = Marshal.GetLastPInvokeError();
            if (error != WouldBlock) throw Failure(path, error);
            handle.Dispose();
            return null;
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    public void Dispose() => handle.Dispose();

    private static IOException Failure(string path, int error) => new($"{path}: {Marshal.GetPInvokeErrorMessage(error)}");

    [LibraryImport("libc", EntryPoint = "open", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int Open(string path, int flags, int mode);

    [LibraryImport("libc", EntryPoint = "flock", SetLastError = true)]
    private static partial int Lock(int descriptor, int operation);
}
