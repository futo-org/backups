using System.Globalization;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Linux.Platform.Mounts;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux;

public static class Composition
{
    private static readonly TimeSpan KeyringProbeLimit = TimeSpan.FromSeconds(5);

    public static DiskSnapshotSources DiskSnapshots(DBusConnection system) => new(new HelperDiskSnapshots(new SnapshotHelper(system)), new SkippedMountFinder());

    public static (AppModel Model, LinuxSecretStore Secrets) RealModel(LinuxPlatform platform, XdgDirectories directories, DBusConnection session, DiskSnapshotSources disks)
    {
        var desktop = platform.Desktop;
        var files = LocalFiles.Standard(desktop);
        var secrets = Secrets(directories, session);
        var discovery = new Discovery(new HttpClient { Timeout = TimeSpan.FromSeconds(8) });
        var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        var account = new AccountService(discovery, http, secrets, platform.OpenAsync, desktop);
        var restic = HelperLocator.Locate(Helper.Restic, desktop);
        var proxy = HelperLocator.Locate(Helper.ResticProxy, desktop);
        IBackupEngine? engine = null;
        string? missing = null;
        if (restic is null || proxy is null)
        {
            var absent = restic is null ? Helper.Restic : Helper.ResticProxy;
            missing = string.Format(CultureInfo.CurrentCulture, Text.ErrorMissingHelperNamed, absent.FileName(desktop));
        }
        else if (CacheFailure(files.ResticCacheDirectory, platform.Home) is { } cacheFailure)
        {
            missing = cacheFailure;
        }
        else
        {
            engine = new BackupEngine(new EngineEnvironment(
                secrets,
                discovery.ResolveAsync,
                (apiRoot, token) => new YuccaClient(apiRoot, http, token),
                new ResticRunner(restic, desktop.ResticVariables),
                new ResticProxyLauncher(proxy, desktop.ResticProxyVariables, SocketPairChannel.OpenAsync),
                files.ResticCacheDirectory,
                Environment.ProcessorCount,
                () => DateTimeOffset.Now)
            {
                Platform = desktop,
                AppVersion = platform.AppVersion,
                DiskSnapshots = disks.Snapshots,
                SkippedMounts = disks.Mounts,
                AlwaysExcluded = platform.MandatoryExcludedPaths,
                MakeS3 = (storage, secret) => new S3Client(storage, secret, S3Http.For(storage, http), () => DateTimeOffset.UtcNow),
            });
        }

        return (new AppModel(engine, account, ConfigStore.Standard(desktop), files, platform, missing), secrets);
    }

    public static string? CacheFailure(string directory, string home)
    {
        try
        {
            Directory.CreateDirectory(directory);
            return null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Log.Warn($"could not create the restic cache: {error.Message}");
            return string.Format(CultureInfo.CurrentCulture, Text.ErrorCacheFolderUnusable, Format.AbbreviatedPath(directory, home, PathStyle.Unix));
        }
    }

    private static LinuxSecretStore Secrets(XdgDirectories directories, DBusConnection session)
    {
        var service = new SecretService(session);
        var file = new FileSecrets(directories.SecretsFile);
        var leftovers = new FileSecrets(Path.Combine(directories.AppState, "keyring-leftovers.json"));
        var keyring = new KeyringSecrets(service, LinuxApp.Id);
        return new LinuxSecretStore(new PreferredSecrets(() => KeyringAnswers(service), keyring, file, leftovers));
    }

    private static bool KeyringAnswers(SecretService service)
    {
        var probe = Task.Run(() => service.IsAvailableAsync());
        try
        {
            return probe.Wait(KeyringProbeLimit) && probe.Result;
        }
        catch (AggregateException)
        {
            return false;
        }
    }
}
