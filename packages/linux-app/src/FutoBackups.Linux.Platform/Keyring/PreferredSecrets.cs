using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Keyring;

public sealed class PreferredSecrets(Func<bool> keyringAvailable, INamedSecrets keyring, FileSecrets file, FileSecrets leftovers) : INamedSecrets
{
    private readonly Lock gate = new();
    private readonly HashSet<string> mayStillLand = [];
    private INamedSecrets? active;

    public PreferredSecrets(bool keyringAvailable, INamedSecrets keyring, FileSecrets file, FileSecrets leftovers)
        : this(() => keyringAvailable, keyring, file, leftovers)
    {
    }

    public SecretStorage Storage { get; private set; } = SecretStorage.Keyring;

    public static bool IsKeyringFailure(Exception error) =>
        error is DBusExceptionBase or SecretPromptDismissedException or SecretLockedException or SecretCollectionUnavailableException or SecretServiceTimeoutException;

    public void Choose() => Active();

    public string? Get(string name) => Active().Get(name);

    public void Set(string name, string value) => Active().Set(name, value);

    public Task SetAsync(string name, string value, CancellationToken cancellationToken) =>
        Task.Run(() => Active().SetAsync(name, value, cancellationToken), cancellationToken);

    public Task DeleteAsync(string name) => Task.Run(() => Delete(name));

    public void Delete(string name)
    {
        var store = Active();
        store.Delete(name);
        if (ReferenceEquals(store, keyring) || leftovers.Get(name) is null) return;
        keyring.Delete(name);
        if (!mayStillLand.Contains(name))
        {
            leftovers.Delete(name);
        }
    }

    private INamedSecrets Active()
    {
        lock (gate)
        {
            if (active is not null) return active;
            if (!keyringAvailable())
            {
                Use(file, SecretStorage.File);
                return file;
            }

            try
            {
                MoveIntoKeyring();
                Use(keyring, SecretStorage.Keyring);
            }
            catch (Exception error) when (IsKeyringFailure(error))
            {
                Use(file, SecretStorage.File);
            }

            return active!;
        }
    }

    private void Use(INamedSecrets secrets, SecretStorage storage)
    {
        active = secrets;
        Storage = storage;
    }

    private void MoveIntoKeyring()
    {
        foreach (var name in leftovers.Names)
        {
            if (file.Get(name) is not null) continue;
            keyring.Delete(name);
            leftovers.Delete(name);
        }

        var names = file.Names;
        var replaced = new List<(string Name, string? Previous)>();
        string? writing = null;
        try
        {
            foreach (var name in names)
            {
                if (file.Get(name) is { } value)
                {
                    replaced.Add((name, keyring.Get(name)));
                    leftovers.Set(name, string.Empty);
                    writing = name;
                    keyring.Set(name, value);
                    writing = null;
                }
            }
        }
        catch (Exception error)
        {
            Restore(replaced, error is SecretServiceTimeoutException ? writing : null);
            throw;
        }

        foreach (var name in names)
        {
            leftovers.Delete(name);
            file.Delete(name);
        }
    }

    private void Restore(List<(string Name, string? Previous)> replaced, string? stillLanding)
    {
        if (stillLanding is not null)
        {
            mayStillLand.Add(stillLanding);
        }

        foreach (var (name, previous) in replaced)
        {
            try
            {
                if (previous is null)
                {
                    keyring.Delete(name);
                    if (name != stillLanding)
                    {
                        leftovers.Delete(name);
                    }
                }
                else
                {
                    keyring.Set(name, previous);
                }
            }
            catch (Exception error) when (IsKeyringFailure(error))
            {
            }
        }
    }
}
