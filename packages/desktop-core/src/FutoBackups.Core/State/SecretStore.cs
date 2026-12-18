namespace FutoBackups.Core.State;

public enum SecretKey
{
    AccessToken,
    MasterKey,
    PendingKeyRotation,
    S3SecretAccessKey,
}

public interface ISecretStore
{
    string? Get(SecretKey key);

    void Set(SecretKey key, string value);

    Task SetAsync(SecretKey key, string value, CancellationToken cancellationToken) =>
        Task.Run(() => Set(key, value), cancellationToken);

    void Delete(SecretKey key);

    Task DeleteAsync(SecretKey key) => Task.Run(() => Delete(key));

    string FailureMessage(Exception error);
}

public sealed class SecretStoreException(string message, Exception innerException) : PlainMessageException(message, innerException);

public static class SecretKeys
{
    public static string Name(this SecretKey key) => key switch
    {
        SecretKey.AccessToken => "access-token",
        SecretKey.MasterKey => "master-key",
        SecretKey.S3SecretAccessKey => "s3-secret-access-key",
        _ => "pending-key-rotation",
    };
}

public sealed class InMemorySecretStore(Dictionary<SecretKey, string>? values = null) : ISecretStore
{
    private readonly Dictionary<SecretKey, string> values = values ?? [];
    private readonly Lock gate = new();

    public string? Get(SecretKey key)
    {
        lock (gate)
        {
            return values.GetValueOrDefault(key);
        }
    }

    public void Set(SecretKey key, string value)
    {
        lock (gate)
        {
            values[key] = value;
        }
    }

    public void Delete(SecretKey key)
    {
        lock (gate)
        {
            values.Remove(key);
        }
    }

    public string FailureMessage(Exception error) => error.Message;
}
