using System.Globalization;

namespace FutoBackups.Linux.Platform;

public sealed record AttachedUsbDevice(int VendorId, int ProductId, string Name);

public static class UsbDevices
{
    public const string SysfsRoot = "/sys/bus/usb/devices";

    private const string HubClass = "09";

    public static IReadOnlyList<AttachedUsbDevice> Scan(string root = SysfsRoot)
    {
        if (!Directory.Exists(root)) return [];
        var devices = new List<AttachedUsbDevice>();
        foreach (var device in Directory.EnumerateDirectories(root).Order(StringComparer.Ordinal))
        {
            if (Path.GetFileName(device).Contains(':', StringComparison.Ordinal)) continue;
            if (Read(device, "idVendor") is not { } vendor || Read(device, "idProduct") is not { } product) continue;
            if (Read(device, "bDeviceClass") == HubClass || Read(device, "removable") == "fixed") continue;
            if (!int.TryParse(vendor, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var vendorId) ||
                !int.TryParse(product, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var productId)) continue;
            devices.Add(new AttachedUsbDevice(vendorId, productId, NameOf(device, vendorId, productId)));
        }

        return devices;
    }

    private static string NameOf(string device, int vendorId, int productId)
    {
        var product = Read(device, "product");
        var manufacturer = Read(device, "manufacturer");
        if (product is { Length: > 0 }) return product;
        if (manufacturer is { Length: > 0 }) return manufacturer;
        return string.Create(CultureInfo.InvariantCulture, $"{vendorId:X4}:{productId:X4}");
    }

    private static string? Read(string device, string attribute)
    {
        try
        {
            var path = Path.Combine(device, attribute);
            return File.Exists(path) ? File.ReadAllText(path).Trim() : null;
        }
        catch (IOException)
        {
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }
}
