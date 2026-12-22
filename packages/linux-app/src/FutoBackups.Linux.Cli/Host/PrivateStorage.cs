using System.Runtime.InteropServices;

namespace FutoBackups.Linux.Cli.Host;

internal static partial class PrivateStorage
{
    private const int CurrentDirectory = -100;
    private const int NoFollow = 0x100;
    private const uint BasicStats = 0x7ff;
    private const int Missing = 2;
    private const int TypeMask = 0xf000;
    private const int DirectoryType = 0x4000;
    private const int RegularFile = 0x8000;

    public static bool Exists(string path, bool directory = false) => Exists(path, directory ? DirectoryType : RegularFile);

    public static bool IsSocket(string path) => Exists(path, 0xc000);

    public static bool IsReplaceableFile(string path) => Statx(CurrentDirectory, path, NoFollow, BasicStats, out var status) == 0
        ? (status.Mode & TypeMask) == RegularFile
        : Marshal.GetLastPInvokeError() == Missing;

    private static bool Exists(string path, int type)
    {
        if (Statx(CurrentDirectory, path, NoFollow, BasicStats, out var status) != 0)
        {
            if (Marshal.GetLastPInvokeError() == Missing) return false;
            throw new IOException();
        }

        if (status.Owner != NativeUser.GetEffectiveUserId() || (status.Mode & TypeMask) != type
            || (type != DirectoryType && status.Links != 1)) throw new InvalidDataException();
        return true;
    }

    public static void EnsureDirectory(string path)
    {
        if (!Exists(path, directory: true)) Directory.CreateDirectory(path, CliConstants.PrivateDirectoryMode);
        if (File.GetUnixFileMode(path) != CliConstants.PrivateDirectoryMode) File.SetUnixFileMode(path, CliConstants.PrivateDirectoryMode);
    }

    public static bool CheckFile(string path)
    {
        if (!Exists(path)) return false;
        if (File.GetUnixFileMode(path) != CliConstants.PrivateFileMode) File.SetUnixFileMode(path, CliConstants.PrivateFileMode);
        return true;
    }

    [StructLayout(LayoutKind.Explicit, Size = 256)]
    private struct FileStatus
    {
        [FieldOffset(16)] public uint Links;
        [FieldOffset(20)] public uint Owner;
        [FieldOffset(28)] public ushort Mode;
    }

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int Statx(int directory, string path, int flags, uint mask, out FileStatus status);
}
