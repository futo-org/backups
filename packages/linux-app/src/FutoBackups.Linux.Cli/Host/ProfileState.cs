using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record BackupDefinition(string Name, AppConfig Config);

internal sealed record ProfileState(string? Name, AppConfig? Config, MachineSettings? Machine)
{
    public IReadOnlyList<BackupDefinition> Backups { get; init; } = [];

    public IReadOnlySet<string> RepositoryIds => Backups.Select(backup => backup.Config.RepositoryId!).ToHashSet(StringComparer.Ordinal);

    public BackupDefinition Select(string? name)
    {
        if (Machine is null) throw new CommandFailure(Output.ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliSetupFirst);
        if (name is null && Backups.Count > 1) throw CommandFailure.Usage(Text.CliSelectBackup);
        return Backups.FirstOrDefault(backup => name is null || string.Equals(backup.Name, name, StringComparison.OrdinalIgnoreCase))
            ?? throw new CommandFailure(Output.ExitCode.NotFound, Verbs.NotFound, Text.CliBackupNotFound);
    }

    public static ProfileState Load(Profile profile)
    {
        new LifecycleStorage(profile).Recover();
        var machine = PrivateStorage.CheckFile(profile.MachineFile) ? MachineSettings.Load(profile) : null;
        PrivateStorage.EnsureDirectory(profile.PrivateDirectory);
        PrivateStorage.EnsureDirectory(profile.CacheDirectory);
        PrivateStorage.EnsureDirectory(profile.TemporaryDirectory);
        PrivateStorage.EnsureDirectory(Path.Combine(profile.CacheDirectory, "restic"));
        PrivateStorage.EnsureDirectory(Path.Combine(profile.CacheDirectory, "restic-tmp"));
        PrivateStorage.EnsureDirectory(profile.BackupsDirectory);
        var hasSecrets = PrivateStorage.CheckFile(profile.SecretsFile);
        var entries = Directory.GetFileSystemEntries(profile.BackupsDirectory).Order(StringComparer.Ordinal).ToArray();
        if (entries.Length == 0)
        {
            if (machine is not null) throw new InvalidDataException();
            PrivateStorage.EnsureDirectory(profile.SetupDirectory);
            var config = Read(profile.Store(null), profile, null, hasSecrets);
            if (config?.RepositoryId is not null) throw new InvalidDataException();
            return new(null, config, null);
        }

        if (PrivateStorage.Exists(profile.SetupDirectory, directory: true) || (machine is null && entries.Length != 1))
        {
            throw new InvalidDataException();
        }

        var backups = new List<BackupDefinition>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var entry in entries)
        {
            var name = Path.GetFileName(entry);
            PrivateStorage.EnsureDirectory(profile.BackupDirectory(name));
            var config = Read(profile.Store(name), profile, machine, true) ?? throw new InvalidDataException();
            if (config.TelemetryConsentedAt is null || config.Folders.Count == 0 || string.IsNullOrWhiteSpace(config.AccountId))
            {
                throw new InvalidDataException();
            }

            if (machine is not null && (config.RepositoryId is null || !ids.Add(config.RepositoryId))) throw new InvalidDataException();
            backups.Add(new BackupDefinition(name, config));
        }

        var first = backups[0];
        return new(first.Name, first.Config, machine) { Backups = backups };
    }

    public static AppConfig? Read(ConfigStore store, Profile profile, MachineSettings? machine, bool required, bool pending = false)
    {
        PrivateStorage.CheckFile(store.FilePath + ".tmp");
        if (!PrivateStorage.CheckFile(store.FilePath))
        {
            if (required) throw new InvalidDataException();
            return null;
        }

        var config = store.Load(string.Empty, ServerDefaults.Home, profile.Desktop);
        if (config.Host is null || !BackupOptions.ValidDevice(config.Host) || config.ServerUrl is null ||
            !BackupOptions.ValidServer(config.ServerUrl) || config.Folders is null || config.Excludes is null || config.Schedule is null ||
            (machine is not null && (config.AccountId != machine.AccountId || config.ServerUrl != machine.ServerUrl)) ||
            (config.RepositoryId is not null && (string.IsNullOrWhiteSpace(config.RepositoryId) || string.IsNullOrWhiteSpace(config.AccountId) ||
                config.TelemetryConsentedAt is null || config.RecoveryKeyConfirmedAt is null || (!pending && config.Folders.Count == 0))))
        {
            throw new InvalidDataException();
        }

        return machine?.Overlay(config) ?? config;
    }
}
