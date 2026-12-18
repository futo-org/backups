using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform;

public static class SecretStores
{
    public const string FileName = "secrets.json";

    private static readonly TimeSpan KeyringProbeLimit = TimeSpan.FromSeconds(5);

    public static LinuxSecretStore Preferred(XdgDirectories directories, DBusConnection session, string appId)
    {
        var service = new SecretService(session);
        var file = new FileSecrets(directories.SecretsFile);
        var leftovers = new FileSecrets(Path.Combine(directories.AppState, "keyring-leftovers.json"));
        var keyring = new KeyringSecrets(service, appId);
        return new LinuxSecretStore(new PreferredSecrets(() => KeyringAnswers(service), keyring, file, leftovers));
    }

    public static LinuxSecretStore FileOnly(string stateDirectory) => new(new FileSecrets(Path.Combine(stateDirectory, FileName)));

    private static bool KeyringAnswers(SecretService service)
    {
        var probe = Task.Run(() => service.IsAvailableAsync());
        try
        {
            return probe.Wait(KeyringProbeLimit) && probe.Result;
        }
        catch (AggregateException)
        {
            return false;
        }
    }
}
