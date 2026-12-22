using FutoBackups.Core.State;

namespace FutoBackups.Linux.Platform;

public static class MachineStates
{
    private static readonly string[] BuiltInPanels = ["eDP", "LVDS", "DSI"];

    public static bool IsExternalDisplay(string? connector) =>
        connector is { Length: > 0 } && !BuiltInPanels.Any(panel => connector.StartsWith(panel, StringComparison.OrdinalIgnoreCase));

    public static MachineState From(MachineSnapshot snapshot, IEnumerable<string?> displayConnectors) =>
        From(snapshot, displayConnectors.Any(IsExternalDisplay));

    public static MachineState From(MachineSnapshot snapshot, bool hasExternalDisplay) => new(
        snapshot.OnPower,
        snapshot.OnEthernet,
        snapshot.OnMeteredConnection,
        hasExternalDisplay,
        snapshot.UsbDevices.Select(device => new UsbDevice(device.VendorId, device.ProductId, device.Name)).ToList());
}
