using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests;

public class DesktopPlatformTests
{
    [Fact]
    public void WindowsKeepsItsConnectionHelpersAndCloudFileExclusion()
    {
        var windows = DesktopPlatform.Windows;

        Assert.Equal("windows", windows.ConnectionType);
        Assert.Equal("windows", windows.TelemetryClient);
        Assert.Same(PathStyle.Windows, windows.PathStyle);
        Assert.Equal(("restic.exe", "restic-proxy.exe"), (windows.ResticFileName, windows.ResticProxyFileName));
        Assert.True(windows.ExcludesCloudFiles);
        Assert.Contains("SystemRoot", windows.ResticVariables);
        Assert.Contains("APPDATA", windows.ResticVariables);
        Assert.DoesNotContain("APPDATA", windows.ResticProxyVariables);
        Assert.EndsWith("FUTO Backups", windows.ConfigDirectory, StringComparison.Ordinal);
    }

    [Fact]
    public void LinuxHasItsOwnConnectionHelpersAndVariables()
    {
        var linux = DesktopPlatform.Linux;

        Assert.Equal("linux", linux.ConnectionType);
        Assert.Equal("linux", linux.TelemetryClient);
        Assert.Same(PathStyle.Unix, linux.PathStyle);
        Assert.Equal(("restic", "restic-proxy"), (linux.ResticFileName, linux.ResticProxyFileName));
        Assert.False(linux.ExcludesCloudFiles);
        Assert.Equal(["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"], linux.ResticVariables);
        Assert.Equal(linux.ResticVariables, linux.ResticProxyVariables);
        Assert.Equal(1, linux.CurrentDefaultExcludesVersion);
    }

    [Theory]
    [InlineData(null, null, "/home/sam/.config/futo-backups", "/home/sam/.cache/futo-backups")]
    [InlineData("", "", "/home/sam/.config/futo-backups", "/home/sam/.cache/futo-backups")]
    [InlineData("relative/config", "relative/cache", "/home/sam/.config/futo-backups", "/home/sam/.cache/futo-backups")]
    [InlineData("/xdg/config", "/xdg/cache", "/xdg/config/futo-backups", "/xdg/cache/futo-backups")]
    public void LinuxKeepsItsFilesWhereTheXdgVariablesSay(string? config, string? cache, string configDirectory, string cacheDirectory)
    {
        var variables = new Dictionary<string, string?> { ["XDG_CONFIG_HOME"] = config, ["XDG_CACHE_HOME"] = cache };

        var linux = DesktopPlatform.ForLinux(variables.GetValueOrDefault, "/home/sam");

        Assert.Equal(configDirectory, linux.ConfigDirectory);
        Assert.Equal(cacheDirectory, linux.CacheDirectory);
    }

    [Fact]
    public void TheStandardFilesSitInThePlatformsDirectories()
    {
        var linux = DesktopPlatform.ForLinux(_ => null, "/home/sam");

        var files = LocalFiles.Standard(linux);

        Assert.Equal(Path.Combine("/home/sam/.config/futo-backups", "config.json"), files.ConfigFile);
        Assert.Equal(files.ConfigFile, ConfigStore.Standard(linux).FilePath);
        Assert.Equal(Path.Combine("/home/sam/.cache/futo-backups", "restic"), files.ResticCacheDirectory);
    }

    [Fact]
    public void TheCurrentPlatformIsTheRunningSystems() =>
        Assert.Same(OperatingSystem.IsWindows() ? DesktopPlatform.Windows : DesktopPlatform.Linux, DesktopPlatform.Current);
}
