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

    public LinuxSecretStore OpenSecrets() => SecretStores.FileOnly(PrivateDirectory);
}
