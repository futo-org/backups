using System.Diagnostics;

using FutoBackups.Core.Onboarding;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Onboarding;

public class FolderSizerTests
{
    [Fact]
    public void AnExcludedFileIsLeftOutOfTheEstimate()
    {
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        File.WriteAllBytes(Path.Combine(folder, "Thumbs.db"), new byte[5]);

        var size = FolderSizer.Measure(folder, ["Thumbs.db"], PathStyle.Current, TestContext.Current.CancellationToken);

        Assert.Equal(new FolderSize.Bytes(10), size);
        Directory.Delete(folder, true);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void AMountTheBackupSkipsIsLeftOutOfTheEstimateWithoutBeingRead(bool unreadable)
    {
        Assert.SkipUnless(!unreadable || OperatingSystem.IsLinux(), "The unreadable mount fixture uses Linux directory permissions.");
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        var drive = Directory.CreateDirectory(Path.Combine(folder, "drive")).FullName;
        File.WriteAllBytes(Path.Combine(drive, "film.mkv"), new byte[100]);
        var cancellation = TestContext.Current.CancellationToken;
        var originalMode = OperatingSystem.IsLinux() ? File.GetUnixFileMode(drive) : default;

        try
        {
            if (unreadable && OperatingSystem.IsLinux())
            {
                File.SetUnixFileMode(drive, UnixFileMode.UserExecute);
                var withoutSkip = FolderSizer.Measure(folder, [], PathStyle.Current, cancellation);
                Assert.SkipUnless(withoutSkip is FolderSize.AtLeast, "This account can enumerate directories without read permission.");
                Assert.Equal(new FolderSize.AtLeast(10), withoutSkip);
            }

            var size = FolderSizer.Measure(folder, [], [drive + Path.DirectorySeparatorChar], PathStyle.Current, cancellation);
            Assert.Equal(new FolderSize.Bytes(10), size);
        }
        finally
        {
            if (unreadable && OperatingSystem.IsLinux()) File.SetUnixFileMode(drive, originalMode);
            Directory.Delete(folder, true);
        }
    }

    [Fact]
    public async Task ALinkBackToTheFolderIsNotFollowed()
    {
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        await LinkAsync(Path.Combine(folder, "loop"), folder);

        var size = FolderSizer.Measure(folder, [], PathStyle.Current, TestContext.Current.CancellationToken);

        Assert.Equal(new FolderSize.Bytes(10), size);
        Directory.Delete(folder, true);
    }

    [Fact]
    public void AnOfflineFileIsLeftOutOfTheEstimate()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Only Windows keeps the offline attribute a cloud placeholder carries.");
        var folder = Directory.CreateTempSubdirectory("futo-size-").FullName;
        File.WriteAllBytes(Path.Combine(folder, "photo.jpg"), new byte[10]);
        var offline = Path.Combine(folder, "cloud.jpg");
        File.WriteAllBytes(offline, new byte[5]);
        File.SetAttributes(offline, FileAttributes.Offline);

        var size = FolderSizer.Measure(folder, [], PathStyle.Current, TestContext.Current.CancellationToken);

        Assert.Equal(new FolderSize.Bytes(10), size);
        Directory.Delete(folder, true);
    }

    private static async Task LinkAsync(string link, string target)
    {
        if (!OperatingSystem.IsWindows())
        {
            Directory.CreateSymbolicLink(link, target);
            return;
        }

        using var junction = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), ["/d", "/c", "mklink", "/J", link, target]) { CreateNoWindow = true, RedirectStandardOutput = true })!;
        await junction.WaitForExitAsync(TestContext.Current.CancellationToken);
    }
}
