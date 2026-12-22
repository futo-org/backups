using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Support;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.DBus;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class InstancePlatform(Profile profile, string device, string version, bool allowServerSelection,
    SynchronizationContext dispatcher) : IPlatform
{
    public DesktopPlatform Desktop { get; } = profile.Desktop;
    public string ComputerName => device;
    public string Home => ServerDefaults.Home;
    public IDiagnosticReport? Diagnostics { get; set; }
    public string AppVersion => version;
    public bool AllowsServerSelection => allowServerSelection;
    public bool LaunchAtLogin { get => false; set => throw new NotSupportedException(); }
    public event Action? MachineChanged { add { } remove { } }

    public void Post(Action action) => dispatcher.Post(_ => action(), null);
    public Task<bool> OpenAsync(Uri url) => Task.FromResult(true);
    public Task<OwnerCheck> ConfirmOwnerAsync(string message) => Task.FromResult(OwnerCheck.Confirmed);
    public static MachineState ReadStatusMachine()
    {
        var system = DBusConnection.System;
        var probe = new MachineProbe(new UPower(system), new NetworkManager(system));
        return MachineStates.From(probe.ReadWithin(TimeSpan.FromSeconds(3)), hasExternalDisplay: false);
    }

    public Func<MachineState>? ReadMachine { get; set; }
    public MachineState Machine() => ReadMachine?.Invoke() ?? new(true, false, false, false, []);
    public Func<IDisposable> InhibitSleep { get; set; } = () =>
        SleepInhibitor.InhibitSystem(new Logind(DBusConnection.System), Text.CommonAppName, Text.StatusBackingUp);

    public IDisposable KeepAwake() => InhibitSleep();

    public void ShowFailureNotification(FailureNotice notice)
    {
    }

    public void WithdrawFailureNotifications()
    {
    }

    public IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths) => NativePath.Folders(paths, profile.RuntimeDirectory);

    public IReadOnlyList<string> MandatoryExcludedPaths(IReadOnlyList<string> folders) =>
        XdgDirectories.Current().MandatoryExcludedPaths(folders, profile.PrivateDirectory);
}
