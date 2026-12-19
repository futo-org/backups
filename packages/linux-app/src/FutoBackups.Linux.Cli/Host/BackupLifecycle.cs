using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class BackupLifecycle(Profile profile, ProfileState state, IAccountService account, string version, TimeProvider clock)
{
    private readonly LifecycleStorage storage = new(profile);

    public async Task RenameAsync(BackupDefinition target, string name, CancellationToken cancellation)
    {
        if (!BackupOptions.ValidName(name)) throw CommandFailure.Usage(Text.CliInvalidName);
        if (state.Backups.Any(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)) ||
            PrivateStorage.Exists(profile.BackupDirectory(name), directory: true)) throw CommandFailure.Usage(Text.CliBackupExists);

        var device = await DeviceRepositories.LoadAsync(account, target.Config, cancellation);
        var original = device.Require(target.Config.RepositoryId!, profile.Desktop.ConnectionType);
        var updated = await device.Api.UpdateRepositoryAsync(original.Id, name, cancellation: cancellation);
        if (updated.Id != original.Id || updated.Name != name) throw CommandFailure.Failed(Text.CliRenameUnverified);
        try
        {
            storage.Rename(target.Name, name);
        }
        catch
        {
            await RollBackAsync(device.Api, original);
            throw;
        }
    }

    private static async Task RollBackAsync(IAccountApi api, RemoteRepository original)
    {
        try
        {
            var restored = await api.UpdateRepositoryAsync(original.Id, original.Name);
            if (restored.Id != original.Id || restored.Name != original.Name) throw new InvalidDataException();
        }
        catch (Exception)
        {
            throw CommandFailure.Failed(Text.CliRenamePartial);
        }
    }

    public async Task<IReadOnlyList<RemoteRepository>> RemoveAsync(BackupDefinition target, bool keepRemote,
        Action<Uri> confirm, CancellationToken cancellation)
    {
        var last = state.Backups.Count == 1;
        if (last && storage.HasPendingAdditions)
        {
            throw CommandFailure.Input(Text.CliLifecyclePending);
        }

        IReadOnlyList<RemoteRepository> remaining = [];
        cancellation.ThrowIfCancellationRequested();
        if (!keepRemote)
        {
            var device = await DeviceRepositories.LoadAsync(account, target.Config, cancellation);
            var selected = device.Require(target.Config.RepositoryId!, profile.Desktop.ConnectionType);
            var deletion = new RepositoryDeletion(account, device, target.Config, selected, last, () => CheckLocalTarget(target));
            remaining = await deletion.RunAsync(confirm, version, clock, cancellation);
        }

        if (!last) storage.Remove(target.Name);
        else
        {
            storage.Detach(state.Machine!);
            if (!keepRemote && remaining.Count == 0) await storage.ResetAsync(account.Secrets, null);
        }

        return remaining;
    }

    private void CheckLocalTarget(BackupDefinition target)
    {
        var current = ProfileState.Load(profile);
        if (current.Machine != state.Machine || current.Backups.Count != state.Backups.Count ||
            !current.Backups.Any(item => item.Name == target.Name && item.Config.RepositoryId == target.Config.RepositoryId) ||
            (current.Backups.Count == 1 && storage.HasPendingAdditions))
        {
            throw CommandFailure.Failed(Text.CliDeletionUnverified);
        }
    }

    public async Task UnlinkAsync(CancellationToken cancellation)
    {
        IAccountApi? signingOut = null;
        if (account.Secrets.Get(SecretKey.AccessToken) is { } token && state.Config is { } config)
        {
            try
            {
                signingOut = await account.ClientAsync(config.ServerUrl, token, cancellation);
            }
            catch (Exception) when (!cancellation.IsCancellationRequested)
            {
            }
        }

        cancellation.ThrowIfCancellationRequested();
        if (state.Backups.Count > 0) storage.Detach(state.Machine ?? MachineSettings.From(state.Backups[0].Config));
        storage.ClearPendingAdditions();
        await storage.ResetAsync(account.Secrets, signingOut);
    }
}
