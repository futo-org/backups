using FutoBackups.Linux.Platform.DBus;

namespace FutoBackups.Linux.Platform;

public sealed record MachineSnapshot(bool OnPower, bool OnEthernet, IReadOnlyList<AttachedUsbDevice> UsbDevices, bool EthernetFromNetworkManager = false, bool OnMeteredConnection = false);

public sealed class MachineProbe(UPower power, NetworkManager network, Func<bool>? ethernetWithoutNetworkManager = null, Func<IReadOnlyList<AttachedUsbDevice>>? usbDevices = null)
{
    public async Task<MachineSnapshot> ReadAsync()
    {
        var battery = power.OnBatteryAsync();
        var primaryType = network.PrimaryConnectionTypeAsync();
        var metered = network.IsMeteredAsync();
        var onBattery = await battery.ConfigureAwait(false);
        var primary = await primaryType.ConfigureAwait(false);
        var onMetered = await metered.ConfigureAwait(false);
        var onEthernet = primary is null ? KernelSaysEthernet() : primary == NetworkManager.EthernetConnectionType;
        return new MachineSnapshot(onBattery != true, onEthernet, (usbDevices ?? (() => UsbDevices.Scan()))(), primary is not null, onMetered);
    }

    public MachineSnapshot Recheck(MachineSnapshot previous) =>
        previous.EthernetFromNetworkManager ? previous : previous with { OnEthernet = KernelSaysEthernet() };

    public MachineSnapshot ReadWithin(TimeSpan limit)
    {
        var battery = Task.Run(power.OnBatteryAsync);
        var primaryType = Task.Run(network.PrimaryConnectionTypeAsync);
        var metered = Task.Run(network.IsMeteredAsync);
        try
        {
            Task.WhenAll(battery, primaryType, metered).Wait(limit);
        }
        catch (AggregateException)
        {
        }

        var onPower = battery.IsCompleted && !(battery.IsCompletedSuccessfully && battery.Result == true);
        var primary = primaryType.IsCompletedSuccessfully ? primaryType.Result : null;
        var onEthernet = primary is null ? KernelSaysEthernet() : primary == NetworkManager.EthernetConnectionType;
        return new MachineSnapshot(onPower, onEthernet, (usbDevices ?? (() => UsbDevices.Scan()))(), primary is not null, metered.IsCompletedSuccessfully && metered.Result);
    }

    private bool KernelSaysEthernet() => (ethernetWithoutNetworkManager ?? (() => NetworkLinks.DefaultRouteUsesEthernet()))();
}
