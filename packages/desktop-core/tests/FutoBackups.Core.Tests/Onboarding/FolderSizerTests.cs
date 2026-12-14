using System.Diagnostics;

using FutoBackups.Core.Onboarding;

namespace FutoBackups.Core.Tests.Onboarding;

public class FolderSizerTests
{
    [Fact]
    public void AnExcludedFileIsLeftOutOfTheEstimate()
    {
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        File.WriteAllBytes(Path.Combine(folder, "Thumbs.db"), new byte[5]);

        var size = FolderSizer.Measure(folder, ["Thumbs.db"], TestContext.Current.CancellationToken);

        Assert.Equal(new FolderSize.Bytes(10), size);
        Directory.Delete(folder, true);
    }

    [Fact]
    public async Task AJunctionInsideTheFolderIsNotFollowed()
    {
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        using var junction = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), ["/d", "/c", "mklink", "/J", Path.Combine(folder, "loop"), folder]) { CreateNoWindow = true, RedirectStandardOutput = true })!;
        await junction.WaitForExitAsync(TestContext.Current.CancellationToken);

        var size = FolderSizer.Measure(folder, [], TestContext.Current.CancellationToken);

        Assert.Equal(new FolderSize.Bytes(10), size);
        Directory.Delete(folder, true);
    }

    [Fact]
    public void AnOfflineFileIsLeftOutOfTheEstimate()
    {
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        var offline = Path.Combine(folder, "cloud.jpg");
        File.WriteAllBytes(offline, new byte[5]);
        File.SetAttributes(offline, FileAttributes.Offline);

        var size = FolderSizer.Measure(folder, [], TestContext.Current.CancellationToken);

        Assert.Equal(new FolderSize.Bytes(10), size);
        Directory.Delete(folder, true);
    }
}
