using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record ProfileState(string? Name, AppConfig? Config, MachineSettings? Machine)
{
    public static ProfileState Load(Profile profile)
    {
        var machine = PrivateStorage.CheckFile(profile.MachineFile) ? MachineSettings.Load(profile) : null;
        PrivateStorage.EnsureDirectory(profile.PrivateDirectory);
        PrivateStorage.EnsureDirectory(profile.CacheDirectory);
        PrivateStorage.EnsureDirectory(profile.TemporaryDirectory);
        PrivateStorage.EnsureDirectory(Path.Combine(profile.CacheDirectory, "restic"));
        PrivateStorage.EnsureDirectory(Path.Combine(profile.CacheDirectory, "restic-tmp"));
        PrivateStorage.EnsureDirectory(profile.BackupsDirectory);
        var entries = Directory.GetFileSystemEntries(profile.BackupsDirectory);
        if (entries.Length > 1) throw new InvalidDataException();
        var name = entries.Length == 0 ? null : Path.GetFileName(entries[0]);
        if (name is not null && PrivateStorage.Exists(profile.SetupDirectory, directory: true)) throw new InvalidDataException();
        if (machine is not null && name is null) throw new InvalidDataException();
        if (name is not null) PrivateStorage.EnsureDirectory(profile.BackupDirectory(name));
        else PrivateStorage.EnsureDirectory(profile.SetupDirectory);

        var store = profile.Store(name);
        PrivateStorage.CheckFile(store.FilePath + ".tmp");
        var hasSecrets = PrivateStorage.CheckFile(profile.SecretsFile);
        if (!PrivateStorage.CheckFile(store.FilePath))
        {
            if (name is not null || hasSecrets) throw new InvalidDataException();
            return new(null, null, null);
        }

        var config = store.Load(string.Empty, ServerDefaults.Home, profile.Desktop);
        if (config.Host is null || !BackupOptions.ValidDevice(config.Host) || config.ServerUrl is null ||
            !BackupOptions.ValidServer(config.ServerUrl) || config.Folders is null || config.Excludes is null || config.Schedule is null)
        {
            throw new InvalidDataException();
        }

        if (name is null && config.RepositoryId is not null) throw new InvalidDataException();
        if (name is not null && (config.TelemetryConsentedAt is null || config.Folders.Count == 0 || string.IsNullOrWhiteSpace(config.AccountId)))
        {
            throw new InvalidDataException();
        }

        if (machine is not null && (config.RepositoryId is null || config.AccountId != machine.AccountId || config.ServerUrl != machine.ServerUrl))
        {
            throw new InvalidDataException();
        }

        if (config.RepositoryId is not null && (string.IsNullOrWhiteSpace(config.RepositoryId) || config.RecoveryKeyConfirmedAt is null))
        {
            throw new InvalidDataException();
        }

        return new(name, machine?.Overlay(config) ?? config, machine);
    }
}
