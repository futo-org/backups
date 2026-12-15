namespace FutoBackups.Linux.Platform.Keyring;

public interface INamedSecrets
{
    string? Get(string name);

    void Set(string name, string value);

    Task SetAsync(string name, string value, CancellationToken cancellationToken);

    void Delete(string name);
}

public enum SecretStorage
{
    Keyring,
    File,
}
