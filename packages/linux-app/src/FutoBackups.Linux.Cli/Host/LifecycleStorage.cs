using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class LifecycleStorage(Profile profile)
{
    private string Adding => Path.Combine(profile.StateDirectory, "adding");
    public bool HasPendingAdditions => PrivateStorage.Exists(Adding, directory: true) && Directory.EnumerateFileSystemEntries(Adding).Any();

    public void ClearPendingAdditions()
    {
        if (PrivateStorage.Exists(Adding, directory: true)) Directory.Delete(Adding, recursive: true);
    }

    private string Reconnecting => Path.Combine(profile.StateDirectory, ".lifecycle-reconnecting");
    private string Detaching => Path.Combine(profile.StateDirectory, ".lifecycle-detaching");
    private string Retired => Path.Combine(profile.StateDirectory, ".lifecycle-retired");

    private Profile Staging(string path) => new(path, profile.CacheDirectory, profile.RuntimeDirectory);

    public void Recover()
    {
        var reconnecting = PrivateStorage.Exists(Reconnecting, directory: true);
        var detaching = PrivateStorage.Exists(Detaching, directory: true);
        if (reconnecting && detaching) throw new InvalidDataException();
        if (reconnecting)
        {
            var staged = Staging(Reconnecting);
            var source = PrivateStorage.CheckFile(staged.MachineFile) ? staged : profile;
            if (!PrivateStorage.CheckFile(source.MachineFile)) throw new InvalidDataException();
            MachineSettings.Load(source);
            if (PrivateStorage.Exists(staged.BackupsDirectory, directory: true))
            {
                if (PrivateStorage.Exists(profile.BackupsDirectory, directory: true)) Directory.Delete(profile.BackupsDirectory);
                Directory.Move(staged.BackupsDirectory, profile.BackupsDirectory);
            }

            if (PrivateStorage.Exists(staged.MachineFile)) File.Move(staged.MachineFile, profile.MachineFile);
            if (PrivateStorage.Exists(profile.SetupDirectory, directory: true)) Directory.Move(profile.SetupDirectory, Retired);
            Directory.Delete(Reconnecting);
        }

        if (detaching)
        {
            var staged = Staging(Detaching);
            if (PrivateStorage.Exists(staged.SetupDirectory, directory: true))
            {
                var config = ProfileState.Read(staged.Store(null), staged, null, required: true);
                if (config is not { RepositoryId: null } || PrivateStorage.Exists(profile.SetupDirectory, directory: true))
                {
                    throw new InvalidDataException();
                }

                if (PrivateStorage.CheckFile(profile.MachineFile))
                {
                    var machine = MachineSettings.Load(profile);
                    if (config.AccountId != machine.AccountId || config.Host != machine.Host || config.ServerUrl != machine.ServerUrl)
                    {
                        throw new InvalidDataException();
                    }
                }

                if (PrivateStorage.Exists(profile.BackupsDirectory, directory: true)) Directory.Move(profile.BackupsDirectory, Retired);
                File.Delete(profile.MachineFile);
                Directory.Move(staged.SetupDirectory, profile.SetupDirectory);
            }

            Directory.Delete(Detaching);
        }

        if (PrivateStorage.Exists(Retired, directory: true)) Directory.Delete(Retired, recursive: true);
    }

    public async Task PublishAsync(IReadOnlyList<BackupDefinition> backups)
    {
        if (backups.Count == 0 || PrivateStorage.Exists(profile.MachineFile) ||
            Directory.EnumerateFileSystemEntries(profile.BackupsDirectory).Any()) throw new InvalidDataException();

        var staged = Temporary();
        try
        {
            PrivateStorage.EnsureDirectory(staged.BackupsDirectory);
            foreach (var backup in backups)
            {
                PrivateStorage.EnsureDirectory(staged.BackupDirectory(backup.Name));
                Save(staged.Store(backup.Name), backup.Config);
            }

            await MachineSettings.From(backups[0].Config).SaveAsync(staged);
            Directory.Move(staged.StateDirectory, Reconnecting);
            Recover();
        }
        finally
        {
            if (Directory.Exists(staged.StateDirectory)) Directory.Delete(staged.StateDirectory, recursive: true);
        }
    }

    private Profile Temporary()
    {
        var path = Path.Combine(profile.StateDirectory, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(path, CliConstants.PrivateDirectoryMode);
        return Staging(path);
    }

    private static void Save(ConfigStore store, AppConfig config)
    {
        var temporary = store.FilePath + ".tmp";
        if (!PrivateStorage.CheckFile(temporary))
        {
            using var file = File.Open(temporary, FileMode.CreateNew, FileAccess.Write);
            File.SetUnixFileMode(file.SafeFileHandle, CliConstants.PrivateFileMode);
        }

        store.Save(config);
    }

    public void Rename(string original, string name)
    {
        var source = profile.BackupDirectory(original);
        var destination = profile.BackupDirectory(name);
        Directory.Move(source, destination);
        try
        {
            var store = profile.Store(name);
            var config = ProfileState.Read(store, profile, null, required: true)!;
            if (config.Runs is not { Count: > 0 } runs) return;
            var prefix = source + Path.DirectorySeparatorChar;
            var updated = runs.Select(run =>
            {
                if (run.SupportLog is not { } path || !Path.IsPathFullyQualified(path)) return run;
                var full = Path.GetFullPath(path);
                return full.StartsWith(prefix, StringComparison.Ordinal)
                    ? run with { SupportLog = Path.Combine(destination, full[prefix.Length..]) }
                    : run;
            }).ToArray();
            if (!updated.SequenceEqual(runs)) Save(store, config with { Runs = updated });
        }
        catch
        {
            Directory.Move(destination, source);
            throw;
        }
    }

    public void Remove(string name)
    {
        Directory.Move(profile.BackupDirectory(name), Retired);
        Directory.Delete(Retired, recursive: true);
    }

    public void Detach(MachineSettings machine)
    {
        var staged = Temporary();
        try
        {
            PrivateStorage.EnsureDirectory(staged.SetupDirectory);
            var config = AppConfig.Defaults(machine.Host, ServerDefaults.Home, profile.Desktop);
            Save(staged.Store(null), machine.Overlay(config) with { RecoveryKeyConfirmedAt = null });
            Directory.Move(staged.StateDirectory, Detaching);
            Recover();
        }
        finally
        {
            if (Directory.Exists(staged.StateDirectory)) Directory.Delete(staged.StateDirectory, recursive: true);
        }
    }

    public async Task ResetAsync(ISecretStore secrets, IAccountApi? signingOut)
    {
        var files = new LocalFiles(profile.MachineFile, profile.CacheDirectory);
        var failed = await new PcReset(files, secrets).RunAsync(signingOut);
        if (failed.Count != 0) throw CommandFailure.Storage(Text.CliStorageFailure);
        if (PrivateStorage.Exists(profile.SetupDirectory, directory: true)) Directory.Delete(profile.SetupDirectory, recursive: true);
    }
}
