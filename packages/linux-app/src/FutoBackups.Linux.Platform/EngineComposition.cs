using System.Globalization;

using FutoBackups.Core;
using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Mounts;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

using Tmds.DBus.Protocol;

using ResticHelper = FutoBackups.Core.Restic.Helper;

namespace FutoBackups.Linux.Platform;

public static class EngineComposition
{
    public static SpeedTestRunner? SpeedTestImages(IPlatform platform) =>
        HelperLocator.Locate(ResticHelper.ResticProxy, platform.Desktop) is { } proxy
            ? new SpeedTestRunner(new ResticProxyCommand(proxy, platform.Desktop.ResticProxyVariables, new ClientHeaders(platform.Desktop.HostApp, platform.AppVersion)))
            : null;

    public static DiskSnapshotSources DiskSnapshots(DBusConnection system) => new(new HelperDiskSnapshots(new SnapshotHelper(system)), new SkippedMountFinder());

    public static (IBackupEngine? Engine, IAccountService Account, string? Missing) Build(IPlatform platform, DesktopPlatform desktop, LocalFiles files, ISecretStore secrets, DiskSnapshotSources snapshots, Action<BackupEngine>? configure = null, string? temporaryDirectory = null)
    {
        var discovery = new Discovery(new HttpClient { Timeout = TimeSpan.FromSeconds(8) });
        var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        var headers = new ClientHeaders(desktop.HostApp, platform.AppVersion);
        headers.AddTo(http);
        var account = new AccountService(discovery, http, secrets, platform.OpenAsync, desktop);
        var restic = HelperLocator.Locate(ResticHelper.Restic, desktop);
        var proxy = HelperLocator.Locate(ResticHelper.ResticProxy, desktop);
        BackupEngine? engine = null;
        string? missing = null;
        if (restic is null || proxy is null)
        {
            var absent = restic is null ? ResticHelper.Restic : ResticHelper.ResticProxy;
            missing = string.Format(CultureInfo.CurrentCulture, Text.ErrorMissingHelperNamed, absent.FileName(desktop));
        }
        else if (CacheFailure(files.ResticCacheDirectory, platform.Home) is { } cacheFailure)
        {
            missing = cacheFailure;
        }
        else
        {
            var command = new ResticProxyCommand(proxy, desktop.ResticProxyVariables, headers);
            engine = new BackupEngine(new EngineEnvironment(
                secrets,
                discovery.ResolveAsync,
                (apiRoot, token) => new YuccaClient(apiRoot, http, token),
                new ResticRunner(restic, desktop.ResticVariables),
                new ResticProxyLauncher(command, SocketPairChannel.OpenAsync),
                files.ResticCacheDirectory,
                Environment.ProcessorCount,
                () => DateTimeOffset.Now)
            {
                Platform = desktop,
                AppVersion = platform.AppVersion,
                DiskSnapshots = snapshots.Snapshots,
                SkippedMounts = snapshots.Mounts,
                SpeedTests = new SpeedTestRunner(command),
                AlwaysExcluded = platform.MandatoryExcludedPaths,
            })
            {
                TemporaryDirectory = temporaryDirectory ?? Path.GetTempPath(),
            };
            configure?.Invoke(engine);
        }

        return (engine, account, missing);
    }

    internal static string? CacheFailure(string directory, string home)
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
}
