namespace FutoBackups.Linux.Platform;

public static class Log
{
    public static void Warn(string message) => Console.Error.WriteLine($"futo-backups: {message}");
}
