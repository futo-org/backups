using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class UsbDevicesTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory("futo-usb-").FullName;

    public void Dispose() => Directory.Delete(root, true);

    [Fact]
    public void PluggedInDevicesAreListedByTheirProductName()
    {
        Device("3-1", ("idVendor", "17ef"), ("idProduct", "30b4"), ("product", "ThinkPad Thunderbolt 4 Dock"), ("removable", "removable"));
        Device("3-2", ("idVendor", "046d"), ("idProduct", "c52b"), ("manufacturer", "Logitech"));
        Device("3-3", ("idVendor", "1a2b"), ("idProduct", "0001"));

        var devices = UsbDevices.Scan(root);

        Assert.Equal(
            [new AttachedUsbDevice(0x17ef, 0x30b4, "ThinkPad Thunderbolt 4 Dock"), new AttachedUsbDevice(0x046d, 0xc52b, "Logitech"), new AttachedUsbDevice(0x1a2b, 0x0001, "1A2B:0001")],
            devices);
    }

    [Fact]
    public void HubsInterfacesAndBuiltInDevicesAreLeftOut()
    {
        Device("usb1", ("idVendor", "1d6b"), ("idProduct", "0002"), ("bDeviceClass", "09"), ("product", "xHCI Host Controller"));
        Device("1-4", ("idVendor", "04f2"), ("idProduct", "b6dd"), ("removable", "fixed"), ("product", "Integrated Camera"));
        Device("1-4:1.0", ("idVendor", "04f2"), ("idProduct", "b6dd"));

        Assert.Empty(UsbDevices.Scan(root));
    }

    [Fact]
    public void AMissingSysfsTreeMeansNoDevices() =>
        Assert.Empty(UsbDevices.Scan(Path.Combine(root, "absent")));

    private void Device(string name, params (string Attribute, string Value)[] attributes)
    {
        var directory = Directory.CreateDirectory(Path.Combine(root, name)).FullName;
        foreach (var (attribute, value) in attributes)
        {
            File.WriteAllText(Path.Combine(directory, attribute), value + "\n");
        }
    }
}
