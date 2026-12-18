using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform.Keyring;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class NamedBackups
{
    private readonly Profile profile;
    private readonly InstanceFactory factory;
    private readonly QueuedEngine? engine;
    private readonly InstancePlatform platform;
    private readonly LinuxSecretStore secrets;
    private readonly HashSet<string> knownIds;

    public NamedBackups(Profile profile, ProfileState state, InstancePlatform platform, LinuxSecretStore secrets, InstanceServices services)
    {
        this.profile = profile;
        this.platform = platform;
        this.secrets = secrets;
        knownIds = new(state.RepositoryIds, StringComparer.Ordinal);
        engine = services.Engine is null ? null : new QueuedEngine(services.Engine, knownIds);
        factory = new InstanceFactory(profile, platform, secrets, services with { Engine = engine }, knownIds);
    }

    public BackupOperations Operations(AppModelInstance instance)
    {
        var files = new LocalFiles(profile.Store(instance.Name).FilePath, profile.CacheDirectory);
        var token = secrets.Get(SecretKey.AccessToken);
        var key = secrets.Get(SecretKey.MasterKey);
        return new BackupOperations(instance.Model, files, Filter);

        string Filter(string message) =>
            (token is not null && message.Contains(token, StringComparison.Ordinal)) ||
            (key is not null && message.Contains(key, StringComparison.OrdinalIgnoreCase)) ? Text.CliCommandFailed : message;
    }

    public BackupSet<AppModelInstance> CreateSet(string? only, bool scheduled, Action? wake = null) =>
        new(cancellation => OpenAsync(only, cancellation), engine, platform.Post, scheduled) { Wake = wake };

    private async Task<IReadOnlyList<AppModelInstance>> OpenAsync(string? only, CancellationToken cancellation)
    {
        var state = ProfileState.Load(profile);
        if (state.Machine is null) throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliSetupFirst);
        knownIds.Clear();
        knownIds.UnionWith(state.RepositoryIds);
        IReadOnlyList<BackupDefinition> selected = only is null ? state.Backups : [state.Select(only)];
        var result = new List<AppModelInstance>();
        try
        {
            foreach (var backup in selected)
            {
                result.Add(await factory.OpenAsync(backup.Name, backup.Config, cancellation));
            }

            return result;
        }
        catch
        {
            await Task.WhenAll(result.Select(item => item.ShutDownAsync(interrupted: false)));
            throw;
        }
    }

    public async Task ChangeSignInAsync(bool logout, Action<LoginState.Waiting> waiting, CancellationToken cancellation)
    {
        var state = ProfileState.Load(profile);
        var first = state.Backups[0];
        await using var instance = await factory.OpenAsync(first.Name, first.Config, cancellation);
        if (logout) instance.Model.Logout();
        else await instance.SignInAsync(waiting);
        await instance.FlushAsync();
        if (MachineSettings.From(instance.Config) != state.Machine) await SyncMachineAsync(instance, [instance]);
    }

    public async Task<BackupDefinition> AddAsync(string name, string? existing, AppConfig requested,
        Func<IReadOnlyList<string>, List<string>> excludes, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        var state = ProfileState.Load(profile);
        if (state.Machine is not { } machine) throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliSetupFirst);
        if (!BackupOptions.ValidName(name)) throw CommandFailure.Usage(Text.CliInvalidName);
        if (state.Backups.Any(item => string.Equals(item.Name, name, StringComparison.OrdinalIgnoreCase)))
        {
            throw CommandFailure.Usage(Text.CliBackupExists);
        }

        if (existing is not null && state.RepositoryIds.Contains(existing)) throw CommandFailure.Input(Text.CliBackupAlreadyAttached);
        if (existing is null && requested.Folders.Count == 0) throw CommandFailure.Usage(Text.CliAddFolderRequired);
        if (engine is null) throw CommandFailure.Failed(Text.CliMissingHelpers);
        if (engine.StoredMasterKey() is not { } key || !RepositoryKeys.IsValidMasterKey(key)) throw CommandFailure.Input(Text.CliKeyMissing);

        var staging = Path.Combine(profile.StateDirectory, "adding");
        PrivateStorage.EnsureDirectory(staging);
        var create = Path.Combine(staging, name);
        var adopt = Path.Combine(staging, name + ".existing");
        var other = existing is null ? adopt : create;
        if (PrivateStorage.Exists(other, directory: true) &&
            ProfileState.Read(new ConfigStore(Path.Combine(other, "config.json")), profile, machine, required: false, pending: true)?.RepositoryId is not null)
        {
            throw CommandFailure.Input(Text.CliAddRetry);
        }

        var directory = existing is null ? create : adopt;
        PrivateStorage.EnsureDirectory(directory);
        var store = new ConfigStore(Path.Combine(directory, "config.json"));
        var pending = ProfileState.Read(store, profile, machine, required: false, pending: true);
        var config = machine.Overlay(requested with { RepositoryId = null, OnboardingCompletedAt = null });
        if (pending?.RepositoryId is { } pendingId)
        {
            if (state.RepositoryIds.Contains(pendingId) || (existing is not null && existing != pendingId)) throw CommandFailure.Input(Text.CliAddRetry);
            config = config with
            {
                RepositoryId = pendingId,
                WriteOnce = pending.WriteOnce,
                Folders = requested.Folders.Count == 0 ? pending.Folders : requested.Folders,
            };
        }

        await using (var instance = await factory.OpenAsync(name, config, cancellation, store))
        {
            var model = instance.Model;
            if (!model.HasSession) throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CommonNotSignedIn);
            await instance.CheckConnectionAsync(existing);
            if (model.Config.RepositoryId is null)
            {
                if (existing is null) await instance.CreateAsync(key);
                else await instance.AdoptAsync(existing);
            }

            cancellation.ThrowIfCancellationRequested();
            if (model.Config.RepositoryId is not { } id || state.RepositoryIds.Contains(id)) throw CommandFailure.Failed(Text.CliBackupAlreadyAttached);
            if (model.Config.Folders.Count == 0) throw CommandFailure.Input(Text.CliRestoreFoldersNeeded);
            if (requested.Folders.Count == 0)
            {
                var patterns = excludes(model.Config.Folders);
                model.UpdateConfig(current => current with { Excludes = patterns });
            }

            if (await model.RenameRepositoryAsync(name) is not null) throw CommandFailure.Failed(Text.CliRenameFailed);
            var retention = RetentionPresets.Matching(requested.SnapshotRetention) ?? throw new InvalidDataException();
            model.FinishOnboarding(model.Config.Folders, retention, backUpNow: false);
            model.UpdateConfig(machine.Overlay);
            await instance.FlushAsync();
            config = model.Config;
        }

        Directory.Move(directory, profile.BackupDirectory(name));
        knownIds.Add(config.RepositoryId!);
        return new BackupDefinition(name, config);
    }

    public async Task SyncMachineAsync(AppModelInstance source, IReadOnlyList<AppModelInstance> instances)
    {
        var machine = MachineSettings.From(source.Config);
        await machine.SaveAsync(profile);
        foreach (var instance in instances)
        {
            if (!ReferenceEquals(instance, source)) instance.Model.UpdateConfig(machine.Overlay);
            await instance.FlushAsync();
        }
    }
}
