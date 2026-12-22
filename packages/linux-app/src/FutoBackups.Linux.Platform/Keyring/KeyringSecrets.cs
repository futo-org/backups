namespace FutoBackups.Linux.Platform.Keyring;

public sealed class KeyringSecrets(SecretService service, string application) : INamedSecrets
{
    public const string Schema = "org.futo.Backups.Secret";

    public string? Get(string name) => Run(() => service.GetAsync(Attributes(name)));

    public string? Observe(string name)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        return Run(() => service.ObserveAsync(Attributes(name), timeout.Token));
    }

    public void Set(string name, string value) => Run(async () =>
    {
        await service.SetAsync($"FUTO Backups ({name})", Attributes(name), value).ConfigureAwait(false);
        return true;
    });

    public Task SetAsync(string name, string value, CancellationToken cancellationToken) =>
        service.SetAsync($"FUTO Backups ({name})", Attributes(name), value, cancellationToken);

    public void Delete(string name) => Run(async () =>
    {
        await service.DeleteAsync(Attributes(name)).ConfigureAwait(false);
        return true;
    });

    private Dictionary<string, string> Attributes(string name) => new()
    {
        ["xdg:schema"] = Schema,
        ["application"] = application,
        ["key"] = name,
    };

    private static T Run<T>(Func<Task<T>> call) => Task.Run(call).GetAwaiter().GetResult();
}
