using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class XdgDirectoriesTests
{
    [Fact]
    public void UnsetVariablesFallBackToTheSpecDefaultsUnderHome()
    {
        var directories = XdgDirectories.FromEnvironment(name => name == "HOME" ? "/home/ada" : null);

        Assert.Equal("/home/ada/.config/futo-backups", directories.AppConfig);
        Assert.Equal("/home/ada/.cache/futo-backups", directories.AppCache);
        Assert.Equal("/home/ada/.local/state/futo-backups", directories.AppState);
        Assert.Equal("/home/ada/.config/autostart", directories.Autostart);
    }

    [Fact]
    public void SetVariablesWin()
    {
        var variables = new Dictionary<string, string>
        {
            ["HOME"] = "/home/ada",
            ["XDG_CONFIG_HOME"] = "/cfg",
            ["XDG_CACHE_HOME"] = "/cache",
            ["XDG_STATE_HOME"] = "/state",
            ["XDG_DATA_HOME"] = "/data",
        };

        var directories = XdgDirectories.FromEnvironment(variables.GetValueOrDefault);

        Assert.Equal("/cfg/futo-backups", directories.AppConfig);
        Assert.Equal("/cache/futo-backups", directories.AppCache);
        Assert.Equal("/state/futo-backups", directories.AppState);
        Assert.Equal("/data", directories.Data);
    }

    [Theory]
    [InlineData("")]
    [InlineData("relative/config")]
    public void EmptyOrRelativeValuesAreIgnoredAsTheSpecRequires(string value)
    {
        var directories = XdgDirectories.FromEnvironment(name => name switch
        {
            "HOME" => "/home/ada",
            "XDG_CONFIG_HOME" => value,
            _ => null,
        });

        Assert.Equal("/home/ada/.config", directories.Config);
    }
}
