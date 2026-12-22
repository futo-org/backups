using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class Reconnect(Profile profile, InstanceServices services, TimeProvider clock, Random random)
{
    public async Task<IReadOnlyList<BackupDefinition>?> TryPrepareAsync(AppConfig config, DeviceRepositories device, string key,
        Func<AppConfig, AppConfig> applyExcludes, CancellationToken cancellation)
    {
        if (config.RepositoryId is not null || config.TelemetryConsentedAt is null || PrivateStorage.Exists(profile.MachineFile) ||
            Directory.EnumerateFileSystemEntries(profile.BackupsDirectory).Any()) throw new InvalidDataException();
        if (!RepositoryKeys.IsValidMasterKey(key)) throw CommandFailure.Input(Text.ErrorInvalidRecoveryKey);
        if (device.Attached.Length == 0) throw CommandFailure.Input(Text.CliNoReconnect);
        var engine = services.Engine ?? throw CommandFailure.Failed(Text.CliMissingHelpers);
        var secrets = services.Account.Secrets;
        var stored = secrets.Get(SecretKey.MasterKey);
        if (stored is not null && !RepositoryKeys.Matches(key, stored)) throw CommandFailure.Input(Text.CliDifferentKey);
        if (secrets.Get(SecretKey.PendingKeyRotation) is not null || stored != engine.StoredMasterKey()) throw new InvalidDataException();
        var repositories = device.Attached.OrderBy(repo => repo.Id, StringComparer.Ordinal).ToList();
        foreach (var repository in repositories)
        {
            device.Require(repository.Id, profile.Desktop.ConnectionType);
            cancellation.ThrowIfCancellationRequested();
            var result = await engine.UnlockExistingRepositoryAsync(repository.Id, key, stored is not null, config, cancellation);
            if (result == ExistingBackupUnlock.WrongKey && stored is null) return null;
            if (result != ExistingBackupUnlock.Unlocked) throw CommandFailure.Input(Text.ErrorKeyDoesNotOpenBackup);
        }

        cancellation.ThrowIfCancellationRequested();
        if (stored != secrets.Get(SecretKey.MasterKey)) throw new InvalidDataException();
        if (stored is null) engine.ImportMasterKey(key);
        if (secrets.Get(SecretKey.MasterKey) is not { } saved || !RepositoryKeys.Matches(key, saved)) throw new InvalidDataException();

        var now = clock.GetUtcNow();
        var machine = MachineSettings.From(config with { RecoveryKeyConfirmedAt = now });
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var backups = new List<BackupDefinition>();
        foreach (var repository in repositories)
        {
            var name = UniqueName(DeviceRepositories.SafeName(repository, secrets), used);
            var backup = machine.Overlay(AppConfig.Defaults(config.Host, ServerDefaults.Home, profile.Desktop)) with
            {
                RepositoryId = repository.Id,
                WriteOnce = repository.Worm,
                Retention = SnapshotRetention.KeepAll,
                Schedule = ServerDefaults.SpreadSchedule(random),
            };
            var snapshots = await engine.SnapshotsAsync(backup, cancellation);
            var paths = snapshots.MaxBy(snapshot => snapshot.Time)?.Paths ?? [];
            var folders = NativePath.Folders(paths.Where(path => Path.IsPathFullyQualified(path) && !path.Any(char.IsControl)),
                profile.RuntimeDirectory);
            var paused = folders.Count == 0 || folders.Count != paths.Count;
            if (folders.Count == 0) folders = [BackupOptions.DefaultFolder];
            backup = backup.CompletingOnboarding(folders, now, profile.Desktop.PathStyle) with
            {
                SchedulePaused = paused,
            };
            backups.Add(new(name, applyExcludes(backup)));
        }

        var current = (await DeviceRepositories.LoadAsync(services.Account, config, cancellation)).FoldersOnly();
        if (current.Connection != device.Connection || current.Attached.Length != repositories.Count ||
            repositories.Any(repo => !current.Attached.Any(item => item.Id == repo.Id && item.ConnectionType == repo.ConnectionType &&
                item.Worm == repo.Worm && item.Name == repo.Name))) throw CommandFailure.Failed(Text.CliReconnectChanged);
        if (secrets.Get(SecretKey.MasterKey) != saved) throw new InvalidDataException();
        return backups;
    }

    private static string UniqueName(string value, HashSet<string> used)
    {
        const int maximum = 32;
        var name = new string(value.ToLowerInvariant().Select(c => char.IsAsciiLetterOrDigit(c) ? c : '-').ToArray()).Trim('-');
        if (name.Length == 0) name = BackupOptions.DefaultName;
        if (name.Length > maximum) name = name[..maximum];
        var candidate = name;
        for (var index = 2; !used.Add(candidate); index++)
        {
            var suffix = "-" + index.ToString(CultureInfo.InvariantCulture);
            candidate = name[..Math.Min(name.Length, maximum - suffix.Length)] + suffix;
        }

        return candidate;
    }
}
