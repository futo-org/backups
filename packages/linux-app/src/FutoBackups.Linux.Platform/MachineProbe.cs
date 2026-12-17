using FutoBackups.Linux.Platform.DBus;

namespace FutoBackups.Linux.Platform;

public sealed record MachineSnapshot(bool OnPower, bool OnEthernet, IReadOnlyList<AttachedUsbDevice> UsbDevices);

public sealed class MachineProbe(UPower power, NetworkManager network, Func<bool>? ethernetWithoutNetworkManager = null, Func<IReadOnlyList<AttachedUsbDevice>>? usbDevices = null)
{
    public async Task<MachineSnapshot> ReadAsync()
    {
        var battery = power.OnBatteryAsync();
        var primaryType = network.PrimaryConnectionTypeAsync();
        var onBattery = await battery.ConfigureAwait(false);
        var primary = await primaryType.ConfigureAwait(false);
        var onEthernet = primary is null
            ? (ethernetWithoutNetworkManager ?? (() => NetworkLinks.DefaultRouteUsesEthernet()))()
            : primary == NetworkManager.EthernetConnectionType;
        return new MachineSnapshot(onBattery != true, onEthernet, (usbDevices ?? (() => UsbDevices.Scan()))());
    }

    public MachineSnapshot Read() => Task.Run(ReadAsync).GetAwaiter().GetResult();
}
