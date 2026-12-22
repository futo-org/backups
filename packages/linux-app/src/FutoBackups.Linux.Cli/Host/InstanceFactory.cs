using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record InstanceServices(IBackupEngine? Engine, IAccountService Account)
{
    public AutomaticSpeedTests? AutomaticSpeedTests { get; init; }

    public static InstanceServices Build(Profile profile, InstancePlatform platform, LinuxSecretStore secrets)
    {
        var system = DBusConnection.System;
        platform.Diagnostics = new LinuxDiagnosticReport(new SnapshotHelper(system), Log.Recent);
        var (engine, account, _) = EngineComposition.Build(platform, platform.Desktop, LocalFiles.Standard(platform.Desktop),
            secrets, EngineComposition.DiskSnapshots(system), temporaryDirectory: profile.TemporaryDirectory);
        return new(engine, account) { AutomaticSpeedTests = AutomaticSpeedTests.Standard(platform.Desktop) };
    }
}

internal sealed class InstanceFactory(Profile profile, InstancePlatform platform, LinuxSecretStore secrets, InstanceServices services, IReadOnlySet<string>? knownIds = null)
{
    public async Task<AppModelInstance> OpenAsync(string? name, AppConfig config, CancellationToken cancellation, ConfigStore? staged = null)
    {
        if (config.RepositoryId is null) config = config with { RecoveryKeyConfirmedAt = null };
        var store = staged ?? profile.Store(name);
        if (!File.Exists(store.FilePath) || !AppModelInstance.IsSaved(store, config))
        {
            store.Save(config);
            File.SetUnixFileMode(store.FilePath, CliConstants.PrivateFileMode);
        }

        var files = new LocalFiles(store.FilePath, profile.CacheDirectory);
        var model = new AppModel(services.Engine, services.Account, store, files, platform, null, automaticSpeedTests: services.AutomaticSpeedTests);
        var instance = new AppModelInstance(model, store, services, platform, name, knownIds, cancellation);
        try
        {
            if (model.ConfigLoadFailure is not null) throw new InvalidDataException();
            await secrets.PrepareAsync([SecretKey.AccessToken, SecretKey.MasterKey]);
            try
            {
                await model.StartAsync(cancellation);
            }
            finally
            {
                secrets.EndStartup();
            }

            if (model.SessionLoadFailure is not null) throw new InvalidDataException();
            cancellation.ThrowIfCancellationRequested();
            return instance;
        }
        catch
        {
            await instance.DisposeAsync();
            throw;
        }
    }
}
