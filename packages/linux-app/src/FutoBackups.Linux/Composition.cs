using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux;

public static class Composition
{
    public static (AppModel Model, LinuxSecretStore Secrets) RealModel(LinuxPlatform platform, XdgDirectories directories, DBusConnection session, DiskSnapshotSources disks)
    {
        var desktop = platform.Desktop;
        var files = LocalFiles.Standard(desktop);
        var secrets = SecretStores.Preferred(directories, session, LinuxApp.Id);
        var (engine, account, missing) = EngineComposition.Build(platform, desktop, files, secrets, disks);
        return (new AppModel(engine, account, ConfigStore.Standard(desktop), files, platform, missing, automaticSpeedTests: AutomaticSpeedTests.Standard(desktop)), secrets);
    }
}
