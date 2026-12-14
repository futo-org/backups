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

public static class PlaceholderAttributes
{
    private const FileAttributes RecallOnOpen = (FileAttributes)0x40000;
    private const FileAttributes RecallOnDataAccess = (FileAttributes)0x400000;

    public static bool IsCloudOnly(FileAttributes attributes) =>
        (attributes & (RecallOnDataAccess | RecallOnOpen | FileAttributes.Offline)) != 0;

    public static bool IsCloudOnlyFolder(FileAttributes attributes) => (attributes & (RecallOnOpen | RecallOnDataAccess)) != 0;
}
