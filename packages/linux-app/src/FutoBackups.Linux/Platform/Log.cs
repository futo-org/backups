namespace FutoBackups.Linux.Platform;

public static class Log
{
    private const int Capacity = 200;
    private static readonly Lock Gate = new();
    private static readonly Queue<string> RecentLines = new(Capacity);

    public static void Warn(string message)
    {
        Console.Error.WriteLine($"futo-backups: {message}");
        Record(message);
    }

    internal static void Record(string message)
    {
        var line = $"{DateTimeOffset.Now:O} {DiagnosticText.SafeLine(message)}";
        lock (Gate)
        {
            if (RecentLines.Count == Capacity) RecentLines.Dequeue();
            RecentLines.Enqueue(line);
        }
    }

    internal static IReadOnlyList<string> Recent()
    {
        lock (Gate)
        {
            return RecentLines.ToArray();
        }
    }
}
