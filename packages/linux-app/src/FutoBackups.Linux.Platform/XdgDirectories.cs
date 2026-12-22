namespace FutoBackups.Linux.Platform;

public sealed record XdgDirectories(string Home, string Config, string Cache, string State, string Data)
{
    public const string AppDirectoryName = "futo-backups";

    public static XdgDirectories FromEnvironment(Func<string, string?> variable)
    {
        var home = variable("HOME") is { Length: > 0 } set ? set : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        return new XdgDirectories(
            home,
            Resolve(variable("XDG_CONFIG_HOME"), Path.Combine(home, ".config")),
            Resolve(variable("XDG_CACHE_HOME"), Path.Combine(home, ".cache")),
            Resolve(variable("XDG_STATE_HOME"), Path.Combine(home, ".local", "state")),
            Resolve(variable("XDG_DATA_HOME"), Path.Combine(home, ".local", "share")));
    }

    public static XdgDirectories Current() => FromEnvironment(Environment.GetEnvironmentVariable);

    public string AppConfig => Path.Combine(Config, AppDirectoryName);

    public string AppCache => Path.Combine(Cache, AppDirectoryName);

    public string AppState => Path.Combine(State, AppDirectoryName);

    public IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders, string? state = null) =>
    [
        .. StateFolderExclusions.Paths(state ?? AppState, folders),
        .. StateFolderExclusions.Paths(Path.Combine(Data, AppDirectoryName, "devices"), folders),
        .. StateFolderExclusions.Paths(Path.Combine(AppConfig, "device-keys"), folders),
    ];

    public string Autostart => Path.Combine(Config, "autostart");

    public string SecretsFile => Path.Combine(AppState, "secrets.json");

    private static string Resolve(string? value, string fallback) => value is { Length: > 0 } && Path.IsPathRooted(value) ? value : fallback;
}
