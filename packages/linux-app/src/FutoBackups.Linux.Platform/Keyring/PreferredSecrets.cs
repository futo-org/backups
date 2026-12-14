namespace FutoBackups.Linux.Platform.Keyring;

public sealed class PreferredSecrets : INamedSecrets
{
    private readonly INamedSecrets active;

    public PreferredSecrets(bool keyringAvailable, INamedSecrets keyring, FileSecrets file)
    {
        Storage = keyringAvailable ? SecretStorage.Keyring : SecretStorage.File;
        active = keyringAvailable ? keyring : file;
        if (keyringAvailable)
        {
            MoveIntoKeyring(keyring, file);
        }
    }

    public SecretStorage Storage { get; }

    public string? Get(string name) => active.Get(name);

    public void Set(string name, string value) => active.Set(name, value);

    public void Delete(string name) => active.Delete(name);

    private static void MoveIntoKeyring(INamedSecrets keyring, FileSecrets file)
    {
        foreach (var name in file.Names)
        {
            if (file.Get(name) is not { } value) continue;
            keyring.Set(name, value);
            file.Delete(name);
        }
    }
}
