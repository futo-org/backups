using FutoBackups.Core.State;

namespace FutoBackups.Core.Engine;

public interface ICloudOnlyScanner
{
    CloudOnlySkip? Scan(IReadOnlyList<string> folders, IReadOnlyList<string> excludes, CancellationToken cancellation);
}

public sealed class NoCloudOnlyScan : ICloudOnlyScanner
{
    public CloudOnlySkip? Scan(IReadOnlyList<string> folders, IReadOnlyList<string> excludes, CancellationToken cancellation) => null;
}

public sealed class PlaceholderScanner(Func<string, IEnumerable<FileSystemInfo>>? entries = null) : ICloudOnlyScanner
{
    private const FileAttributes RecallOnOpen = (FileAttributes)0x40000;
    private const FileAttributes RecallOnDataAccess = (FileAttributes)0x400000;

    private static readonly EnumerationOptions Options = new()
    {
        RecurseSubdirectories = false,
        IgnoreInaccessible = true,
        AttributesToSkip = 0,
        ReturnSpecialDirectories = false,
    };

    private readonly Func<string, IEnumerable<FileSystemInfo>> entries = entries ?? Entries;

    public static bool IsCloudOnly(FileAttributes attributes) =>
        (attributes & (RecallOnDataAccess | RecallOnOpen | FileAttributes.Offline)) != 0;

    public static IEnumerable<FileSystemInfo> Entries(string directory) => new DirectoryInfo(directory).EnumerateFileSystemInfos("*", Options);

    public CloudOnlySkip? Scan(IReadOnlyList<string> folders, IReadOnlyList<string> excludes, CancellationToken cancellation)
    {
        var count = 0;
        long bytes = 0;
        var sample = new List<string>();
        var pending = new Stack<string>(folders.Where(Directory.Exists));
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        while (pending.Count > 0)
        {
            cancellation.ThrowIfCancellationRequested();
            var directory = pending.Pop();
            if (!visited.Add(Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory))) || Exclusions.IsExcluded(directory, excludes)) continue;
            try
            {
                foreach (var entry in entries(directory))
                {
                    if (entry is DirectoryInfo)
                    {
                        if ((entry.Attributes & FileAttributes.ReparsePoint) == 0 || IsCloudOnlyFolder(entry.Attributes))
                        {
                            pending.Push(entry.FullName);
                        }

                        continue;
                    }

                    if (!IsCloudOnly(entry.Attributes) || Exclusions.IsExcluded(entry.FullName, excludes)) continue;
                    long length;
                    try
                    {
                        length = ((FileInfo)entry).Length;
                    }
                    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                    {
                        continue;
                    }

                    count++;
                    bytes += length;
                    if (sample.Count < CloudOnlySkip.SampleLimit)
                    {
                        sample.Add(entry.FullName);
                    }
                }
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
            }
        }

        return new CloudOnlySkip(count, bytes, sample);
    }

    private static bool IsCloudOnlyFolder(FileAttributes attributes) => (attributes & (RecallOnOpen | RecallOnDataAccess)) != 0;
}
