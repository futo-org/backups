using System.Text;

namespace FutoBackups.Linux.Platform;

public static class OwnerOnlyFile
{
    private const UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    public static Task WriteAsync(string path, string text, bool overwrite = true) =>
        AtomicFile.WriteAsync(path, Encoding.UTF8.GetBytes(text), OwnerOnly, overwrite);
}
