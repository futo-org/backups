using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Platform;

public sealed class PlaceholderScanner(Func<string, IEnumerable<FileSystemInfo>>? entries = null) : ICloudOnlyScanner
{
    private static readonly EnumerationOptions Options = new()
    {
        RecurseSubdirectories = false,
        IgnoreInaccessible = true,
        AttributesToSkip = 0,
        ReturnSpecialDirectories = false,
    };

    private readonly Func<string, IEnumerable<FileSystemInfo>> entries = entries ?? Entries;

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
            if (!visited.Add(Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory))) || Exclusions.IsExcluded(directory, excludes, PathStyle.Windows)) continue;
            try
            {
                foreach (var entry in entries(directory))
                {
                    if (entry is DirectoryInfo)
                    {
                        if ((entry.Attributes & FileAttributes.ReparsePoint) == 0 || PlaceholderAttributes.IsCloudOnlyFolder(entry.Attributes))
                        {
                            pending.Push(entry.FullName);
                        }

                        continue;
                    }

                    if (!PlaceholderAttributes.IsCloudOnly(entry.Attributes) || Exclusions.IsExcluded(entry.FullName, excludes, PathStyle.Windows)) continue;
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
}
