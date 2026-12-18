using FutoBackups.Platform;

namespace FutoBackups.Windows.Tests.Platform;

public class PlaceholderScannerTests
{
    [Fact]
    public void FilesAndFoldersThatDisappearDuringTheScanAreSkippedAndTheRestIsCounted()
    {
        var root = Directory.CreateTempSubdirectory("futo-cloud-only-").FullName;
        var gone = Directory.CreateDirectory(Path.Combine(root, "gone")).FullName;
        var kept = Directory.CreateDirectory(Path.Combine(root, "kept")).FullName;
        WriteCloudOnlyFile(root, "root.txt");
        WriteCloudOnlyFile(kept, "nested.txt");
        var scanner = new PlaceholderScanner(directory =>
        {
            if (string.Equals(directory, gone, StringComparison.OrdinalIgnoreCase))
            {
                Directory.Delete(gone);
            }

            var entries = PlaceholderScanner.Entries(directory);
            return string.Equals(directory, root, StringComparison.OrdinalIgnoreCase)
                ? entries.Append(new FileInfo(Path.Combine(root, "vanished.txt")))
                : entries;
        });

        var skipped = scanner.Scan([root], [], TestContext.Current.CancellationToken);

        Assert.NotNull(skipped);
        Assert.Equal(2, skipped.Count);
        Assert.Equal(10, skipped.Bytes);
        Directory.Delete(root, true);
    }

    [Fact]
    public void AFolderInsideAnotherScannedFolderCountsItsCloudOnlyFilesOnce()
    {
        var root = Directory.CreateTempSubdirectory("futo-cloud-only-").FullName;
        var child = Directory.CreateDirectory(Path.Combine(root, "child")).FullName;
        WriteCloudOnlyFile(root, "root.txt");
        WriteCloudOnlyFile(child, "nested.txt");

        var skipped = new PlaceholderScanner().Scan([root, child + Path.DirectorySeparatorChar], [], TestContext.Current.CancellationToken);

        Assert.NotNull(skipped);
        Assert.Equal(2, skipped.Count);
        Assert.Equal(10, skipped.Bytes);
        Directory.Delete(root, true);
    }

    private static void WriteCloudOnlyFile(string directory, string name)
    {
        var path = Path.Combine(directory, name);
        File.WriteAllText(path, "12345");
        File.SetAttributes(path, FileAttributes.Offline);
    }
}
