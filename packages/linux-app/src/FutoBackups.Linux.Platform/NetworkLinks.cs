using System.Globalization;

namespace FutoBackups.Linux.Platform;

public static class NetworkLinks
{
    private const string EthernetLinkType = "1";
    private const uint RouteUp = 0x1;
    private const uint RouteReject = 0x200;
    private const uint RouteLocal = 0x80000000;
    private const string AnyIpv4 = "00000000";
    private static readonly string AnyIpv6 = new('0', 32);

    public static bool DefaultRouteUsesEthernet(string procNetRoute = "/proc/net/route", string procNetIpv6Route = "/proc/net/ipv6_route", string sysClassNet = "/sys/class/net")
    {
        bool LinkUp(string name) => IsLinkUp(sysClassNet, name);
        var ipv4 = PreferredIpv4DefaultInterfaces(ReadLines(procNetRoute), LinkUp);
        var ipv6 = Ipv6DefaultInterfaces(ReadLines(procNetIpv6Route), LinkUp);
        return ipv4.Count + ipv6.Count > 0 && ipv4.Concat(ipv6).All(name => IsWiredEthernet(sysClassNet, name));
    }

    internal static IReadOnlyList<string> PreferredIpv4DefaultInterfaces(IEnumerable<string> routeTable, Func<string, bool> linkUp) =>
        Preferred(routeTable.Skip(1)
            .Select(line => line.Split('\t', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .Where(fields => fields.Length > 7 && fields[1] == AnyIpv4 && fields[7] == AnyIpv4 && Usable(Hex(fields[3])) && linkUp(fields[0]))
            .Select(fields => new DefaultRoute(fields[0], Metric(fields[6]))));

    // ipv6_route dumps every FIB table without saying which, so no single default can be trusted to be the one in use.
    internal static IReadOnlyList<string> Ipv6DefaultInterfaces(IEnumerable<string> routeTable, Func<string, bool> linkUp) =>
        [.. routeTable
            .Select(line => line.Split(' ', StringSplitOptions.RemoveEmptyEntries))
            .Where(fields => fields.Length > 9 && fields[0] == AnyIpv6 && fields[1] == "00" && Usable(Hex(fields[8])) && linkUp(fields[9]))
            .Select(fields => fields[9])
            .Distinct()];

    private static string[] Preferred(IEnumerable<DefaultRoute> routes)
    {
        var defaults = routes.ToList();
        if (defaults.Count == 0) return [];
        var lowest = defaults.Min(route => route.Metric);
        return [.. defaults.Where(route => route.Metric == lowest).Select(route => route.Device).Distinct()];
    }

    private static bool Usable(uint flags) => (flags & RouteUp) != 0 && (flags & (RouteReject | RouteLocal)) == 0;

    private static uint Hex(string field) => uint.Parse(field, NumberStyles.HexNumber, CultureInfo.InvariantCulture);

    private static uint Metric(string field) =>
        uint.TryParse(field, NumberStyles.None, CultureInfo.InvariantCulture, out var unsigned)
            ? unsigned
            : unchecked((uint)int.Parse(field, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture));

    private static bool IsLinkUp(string sysClassNet, string name)
    {
        var link = Path.Combine(sysClassNet, name);
        return ReadOrNull(Path.Combine(link, "operstate")) == "up" || ReadOrNull(Path.Combine(link, "carrier")) == "1";
    }

    private static bool IsWiredEthernet(string sysClassNet, string name)
    {
        var link = Path.Combine(sysClassNet, name);
        return ReadOrNull(Path.Combine(link, "type")) == EthernetLinkType
            && ReadOrNull(Path.Combine(link, "operstate")) == "up"
            && !Directory.Exists(Path.Combine(link, "wireless"))
            && !Directory.Exists(Path.Combine(link, "phy80211"));
    }

    private static string[] ReadLines(string path)
    {
        try
        {
            return File.Exists(path) ? File.ReadAllLines(path) : [];
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return [];
        }
    }

    private static string? ReadOrNull(string path)
    {
        try
        {
            return File.Exists(path) ? File.ReadAllText(path).Trim() : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private readonly record struct DefaultRoute(string Device, uint Metric);
}
