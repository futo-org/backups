namespace FutoBackups.Linux.Platform;

public static class CrashReport
{
    private const UnixFileMode OwnerOnlyDirectory = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;

    public static void Write(string path, object? error)
    {
        try
        {
            Log.Record($"Unhandled error ({error?.GetType().Name ?? "unknown"})");
            Directory.CreateDirectory(Path.GetDirectoryName(path)!, OwnerOnlyDirectory);
            File.AppendAllText(path, $"{DateTimeOffset.Now:O} {error}\n\n");
        }
        catch (Exception)
        {
        }
    }
}
