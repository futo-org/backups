namespace FutoBackups.Linux.Platform.Keyring;

public interface INamedSecrets
{
    SecretStorage Storage => SecretStorage.Keyring;

    void Choose()
    {
    }

    string? Get(string name);

    void Set(string name, string value);

    Task SetAsync(string name, string value, CancellationToken cancellationToken);

    void Delete(string name);

    Task DeleteAsync(string name) => Task.Run(() => Delete(name));
}

public enum SecretStorage
{
    Keyring,
    File,
}
