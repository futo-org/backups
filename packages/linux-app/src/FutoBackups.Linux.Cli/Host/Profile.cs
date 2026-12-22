using FutoBackups.Core;
using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class Profile(string stateDirectory, string cacheDirectory, string runtimeDirectory)
{
    public static Profile System { get; } = new(CliConstants.StateDirectory, CliConstants.CacheDirectory, CliConstants.RuntimeDirectory);

    public string StateDirectory { get; } = stateDirectory;
    public string CacheDirectory { get; } = cacheDirectory;
    public string RuntimeDirectory { get; } = runtimeDirectory;
    public string MachineFile => Path.Combine(StateDirectory, CliConstants.MachineFileName);
    public string PrivateDirectory => Path.Combine(StateDirectory, CliConstants.PrivateDirectoryName);
    public string SecretsFile => Path.Combine(PrivateDirectory, SecretStores.FileName);

    public string BackupsDirectory => Path.Combine(StateDirectory, "backups");
    public string SetupDirectory => Path.Combine(StateDirectory, "setup");
    public string TemporaryDirectory => Path.Combine(CacheDirectory, "tmp");

    public DesktopPlatform Desktop => DesktopPlatform.Linux with
    {
        HostApp = CliConstants.HostApp,
        ConfigDirectory = StateDirectory,
        CacheDirectory = CacheDirectory,
        DefaultExcludesByVersion = ServerDefaults.ExcludesByVersion,
    };

    public string BackupDirectory(string name) => BackupOptions.ValidName(name)
        ? Path.Combine(BackupsDirectory, name)
        : throw new InvalidDataException();

    public ConfigStore Store(string? name) => new(Path.Combine(name is null ? SetupDirectory : BackupDirectory(name), "config.json"));

    public LinuxSecretStore OpenSecrets() => SecretStores.FileOnly(PrivateDirectory);
}
