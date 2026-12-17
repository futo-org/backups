namespace FutoBackups.Linux.Platform.Keyring;

public interface INamedSecrets
{
    string? Get(string name);

    void Set(string name, string value);

    void Delete(string name);
}

public enum SecretStorage
{
    Keyring,
    File,
}
