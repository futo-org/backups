using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.ResticWrapper;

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
    [InlineData(null)]
    [InlineData("/home/ada")]
    public void TheSecretsFileAndTheRestOfTheAppsStateAreNeverBackedUp(string? stateHome)
    {
        var directories = XdgDirectories.FromEnvironment(name => name switch
        {
            "HOME" => "/home/ada",
            "XDG_STATE_HOME" => stateHome,
            _ => null,
        });
        var excludes = Exclusions.EndingWith(StateFolderExclusions.Paths(directories.AppState, ["/home/ada"]), ["!/home/ada/**"], PathStyle.Unix);

        Assert.True(Exclusions.IsExcluded(directories.SecretsFile, excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded(Path.Combine(directories.AppState, "keyring-leftovers.json"), excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded("/home/ada/Documents", excludes, PathStyle.Unix));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void HomeBackupsExcludeDeviceWorkAndKeysThroughAliases(bool customData)
    {
        var root = Directory.CreateTempSubdirectory("futo-device-home-");
        try
        {
            var home = root.CreateSubdirectory("home").FullName;
            var data = root.CreateSubdirectory("other-data").FullName;
            var alias = Path.Combine(home, "app-data");
            Directory.CreateSymbolicLink(alias, data);
            var directories = XdgDirectories.FromEnvironment(name => name switch
            {
                "HOME" => home,
                "XDG_DATA_HOME" => customData ? alias : null,
                _ => null,
            });
            var location = customData ? data : Path.Combine(home, ".local", "share");
            var devices = Path.Combine(location, "futo-backups", "devices");
            var cache = Directory.CreateDirectory(Path.Combine(devices, "cache-123")).FullName;
            var exports = Directory.CreateDirectory(Path.Combine(devices, "exports")).FullName;
            var keys = Directory.CreateDirectory(Path.Combine(directories.AppConfig, "device-keys")).FullName;
            string[] files = [Path.Combine(cache, "pack"), Path.Combine(exports, "archive"), Path.Combine(keys, "credentials.key")];
            foreach (var path in files) File.WriteAllText(path, "test");

            var paths = directories.MandatoryExcludedPaths([home, data]);
            var excludes = Exclusions.EndingWith(paths, ["!**"], PathStyle.Unix);
            foreach (var path in files) Assert.True(Exclusions.IsExcluded(path, excludes, PathStyle.Unix), path);
            Assert.True(Exclusions.IsExcluded(Path.Combine(directories.Data, "futo-backups", "devices", "exports"), excludes, PathStyle.Unix));
            Assert.True(Exclusions.IsExcluded(directories.SecretsFile, excludes, PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Path.Combine(location, "futo-backups", "devices-other"), excludes, PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Path.Combine(home, "Documents"), excludes, PathStyle.Unix));
        }
        finally
        {
            root.Delete(true);
        }
    }

    [Fact]
    public void AStateFolderReachedThroughALinkIsNeverBackedUpFromWhereItReallyIs()
    {
        var root = Directory.CreateTempSubdirectory("futo-state-").FullName;
        try
        {
            var data = Directory.CreateDirectory(Path.Combine(root, "srv", "ada")).FullName;
            var realState = Directory.CreateDirectory(Path.Combine(data, "state")).FullName;
            var home = Directory.CreateDirectory(Path.Combine(root, "home", "ada")).FullName;
            Directory.CreateDirectory(Path.Combine(home, ".local"));
            Directory.CreateSymbolicLink(Path.Combine(home, ".local", "state"), realState);
            var directories = XdgDirectories.FromEnvironment(name => name == "HOME" ? home : null);

            var excludes = Exclusions.EndingWith(StateFolderExclusions.Paths(directories.AppState, [data, home]), [], PathStyle.Unix);

            Assert.True(Exclusions.IsExcluded(Path.Combine(realState, XdgDirectories.AppDirectoryName, "secrets.json"), excludes, PathStyle.Unix));
            Assert.True(Exclusions.IsExcluded(directories.SecretsFile, excludes, PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Path.Combine(realState, "other-app"), excludes, PathStyle.Unix));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public void AnAppStateFolderThatIsALinkIsNeverBackedUpFromWhereItPoints()
    {
        var root = Directory.CreateTempSubdirectory("futo-state-").FullName;
        try
        {
            var data = Directory.CreateDirectory(Path.Combine(root, "srv", "data")).FullName;
            var target = Directory.CreateDirectory(Path.Combine(data, "private-state")).FullName;
            var home = Directory.CreateDirectory(Path.Combine(root, "home", "ada")).FullName;
            var state = Directory.CreateDirectory(Path.Combine(home, ".local", "state")).FullName;
            Directory.CreateSymbolicLink(Path.Combine(state, XdgDirectories.AppDirectoryName), target);
            var directories = XdgDirectories.FromEnvironment(name => name == "HOME" ? home : null);

            var excludes = Exclusions.EndingWith(StateFolderExclusions.Paths(directories.AppState, [data]), [], PathStyle.Unix);

            Assert.True(Exclusions.IsExcluded(Path.Combine(target, "secrets.json"), excludes, PathStyle.Unix));
            Assert.True(Exclusions.IsExcluded(directories.SecretsFile, excludes, PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Path.Combine(data, "private-notes"), excludes, PathStyle.Unix));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public void StateAndItsContentsAreExcludedThroughBindMountsOfTheSameFilesystemLocation()
    {
        var root = Directory.CreateTempSubdirectory("futo-mount-").FullName;
        try
        {
            var home = Directory.CreateDirectory(Path.Combine(root, "home")).FullName;
            var directories = XdgDirectories.FromEnvironment(name => name == "HOME" ? home : null);
            Directory.CreateDirectory(directories.AppState);
            var view = Directory.CreateDirectory(Path.Combine(root, "backup")).FullName;
            var parentBind = Path.Combine(view, "home view");
            var stateBind = Path.Combine(view, "state");
            var fileBind = Path.Combine(view, "file");
            var unrelated = Path.Combine(view, "unrelated");
            var linkedRoot = Path.Combine(root, "linked");
            Directory.CreateSymbolicLink(linkedRoot, view);
            string[] mounts =
            [
                $"1 0 2:3 /storage {root} rw - ext4 /dev/data rw",
                $"""2 1 2:3 /storage/home {parentBind.Replace(" ", @"\040", StringComparison.Ordinal)} rw - ext4 /dev/data rw""",
                $"3 1 2:3 /storage/home/.local/state/futo-backups {stateBind} rw - ext4 /dev/data rw",
                $"4 1 2:3 /storage/home/.local/state/futo-backups/secrets.json {fileBind} rw - ext4 /dev/data rw",
                $"5 1 2:4 /storage/home/.local/state/futo-backups {unrelated} rw - ext4 /dev/other rw",
            ];

            var paths = StateFolderExclusions.Paths(directories.AppState, [linkedRoot], mounts);
            var excludes = Exclusions.EndingWith(paths, [$"!{linkedRoot}/**"], PathStyle.Unix);

            Assert.True(Exclusions.IsExcluded(Path.Combine(linkedRoot, "home view", ".local", "state", "futo-backups", "secrets.json"), excludes, PathStyle.Unix));
            Assert.True(Exclusions.IsExcluded(Path.Combine(linkedRoot, "state", "keyring-leftovers.json"), excludes, PathStyle.Unix));
            Assert.True(Exclusions.IsExcluded(Path.Combine(linkedRoot, "file"), excludes, PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Path.Combine(linkedRoot, "home view", "Documents"), excludes, PathStyle.Unix));
            Assert.False(Exclusions.IsExcluded(Path.Combine(linkedRoot, "unrelated", "secrets.json"), excludes, PathStyle.Unix));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public void AFilesystemCoveringTheStateAliasIsNotExcluded()
    {
        var root = Directory.CreateTempSubdirectory("futo-covered-mount-").FullName;
        try
        {
            var state = Directory.CreateDirectory(Path.Combine(root, "home", "ada", "state")).FullName;
            var view = Directory.CreateDirectory(Path.Combine(root, "view")).FullName;
            var covered = Directory.CreateDirectory(Path.Combine(view, "home", "ada", "state")).FullName;
            string[] mounts =
            [
                $"1 0 2:3 /storage {root} rw - ext4 /dev/data rw",
                $"2 1 2:3 /storage {view} rw - ext4 /dev/data rw",
                $"3 2 2:4 / {view}/home rw - ext4 /dev/other rw",
            ];

            var paths = StateFolderExclusions.Paths(state, [view], mounts);

            Assert.Contains(state, paths);
            Assert.DoesNotContain(covered, paths);
        }
        finally
        {
            Directory.Delete(root, true);
        }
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
