using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record DeviceRepositories(IAccountApi Api, string Connection, RemoteRepository[] Attached, IReadOnlySet<string> RepositoryIds)
{
    public static async Task<DeviceRepositories> LoadAsync(IAccountService account, AppConfig config, CancellationToken cancellation)
    {
        if (account.Secrets.Get(SecretKey.AccessToken) is not { } token || string.IsNullOrWhiteSpace(token))
        {
            throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CommonNotSignedIn);
        }

        var client = await account.ClientAsync(config.ServerUrl, token, cancellation);
        var owner = await client.MeAsync(cancellation);
        if (string.IsNullOrWhiteSpace(owner.Id) || owner.Id != config.AccountId) throw CommandFailure.Input(Text.ErrorWrongAccount);
        if (string.IsNullOrWhiteSpace(owner.ConnectionId)) throw CommandFailure.Failed(Text.ErrorDeleteNoConnection);
        var repositories = await client.ListRepositoriesAsync(cancellation);
        var ids = new HashSet<string>(StringComparer.Ordinal);
        if (repositories.Any(repo => string.IsNullOrWhiteSpace(repo.Id) || !ids.Add(repo.Id)))
        {
            throw CommandFailure.Failed(Text.CliReconnectChanged);
        }

        return new(client, owner.ConnectionId, [.. repositories.Where(repo => repo.ConnectionId == owner.ConnectionId)], ids);
    }

    public DeviceRepositories FoldersOnly() => this with { Attached = [.. Attached.Where(repo => !repo.IsAppleDeviceBackup())] };

    public static bool ContainsSecret(string value, ISecretStore secrets) =>
        (secrets.Get(SecretKey.AccessToken) is { Length: > 0 } token && value.Contains(token, StringComparison.Ordinal)) ||
        (secrets.Get(SecretKey.MasterKey) is { Length: > 0 } key && value.Contains(key, StringComparison.OrdinalIgnoreCase));

    public static string SafeName(RemoteRepository repository, ISecretStore secrets) =>
        ContainsSecret(repository.Name, secrets) || RepositoryKeys.NormalizedMasterKey(repository.Name) is not null
            ? BackupOptions.DefaultName : repository.Name;

    public RemoteRepository Require(string id, string type) =>
        Attached.SingleOrDefault(repo => repo.Id == id && repo.ConnectionType == type)
            ?? throw CommandFailure.Failed(Text.CliLifecycleMismatch);
}
