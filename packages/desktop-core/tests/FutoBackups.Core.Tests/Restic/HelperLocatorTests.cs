using FutoBackups.Core.Restic;

namespace FutoBackups.Core.Tests.Restic;

public sealed class HelperLocatorTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory("futo-helpers-").FullName;

    public void Dispose() => Directory.Delete(root, true);

    private string Bundle(Helper helper)
    {
        var path = Path.Combine(root, "Helpers", helper.FileName(DesktopPlatform.Current));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, string.Empty);
        return path;
    }

    [Fact]
    public void AnExistingOverrideWinsOverTheBundledHelper()
    {
        Bundle(Helper.Restic);
        var custom = Path.Combine(root, "custom-restic.exe");
        File.WriteAllText(custom, string.Empty);

        var located = HelperLocator.Locate(Helper.Restic, DesktopPlatform.Current, root, new Dictionary<string, string?> { ["FUTO_BACKUPS_RESTIC"] = custom });

        Assert.Equal(custom, located);
    }

    [Fact]
    public void AnOverrideToAMissingFileFallsBackToTheBundledHelper()
    {
        var bundled = Bundle(Helper.ResticProxy);

        var located = HelperLocator.Locate(Helper.ResticProxy, DesktopPlatform.Current, root, new Dictionary<string, string?> { ["FUTO_BACKUPS_RESTIC_PROXY"] = Path.Combine(root, "gone.exe") });

        Assert.Equal(bundled, located);
    }

    [Fact]
    public void NoHelperAnywhereIsNull() =>
        Assert.Null(HelperLocator.Locate(Helper.Restic, DesktopPlatform.Current, root, new Dictionary<string, string?>()));

    [Theory]
    [InlineData("windows", Helper.Restic, "restic.exe")]
    [InlineData("windows", Helper.ResticProxy, "restic-proxy.exe")]
    [InlineData("linux", Helper.Restic, "restic")]
    [InlineData("linux", Helper.ResticProxy, "restic-proxy")]
    public void EachPlatformNamesItsHelpersItsOwnWay(string platform, Helper helper, string expected) =>
        Assert.Equal(expected, helper.FileName(platform == "windows" ? DesktopPlatform.Windows : DesktopPlatform.Linux));

    [Fact]
    public void TheBundledHelperIsFoundUnderThePlatformsFileName()
    {
        var bundled = Path.Combine(root, "Helpers", "restic");
        Directory.CreateDirectory(Path.GetDirectoryName(bundled)!);
        File.WriteAllText(bundled, string.Empty);

        Assert.Equal(bundled, HelperLocator.Locate(Helper.Restic, DesktopPlatform.Linux, root, new Dictionary<string, string?>()));
        Assert.Null(HelperLocator.Locate(Helper.Restic, DesktopPlatform.Windows, root, new Dictionary<string, string?>()));
    }
}
