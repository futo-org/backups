using System.Globalization;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class NetworkLinksTests : IDisposable
{
    private const string Header = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT";

    private const string AnyIpv6 = "00000000000000000000000000000000";

    private const string Ipv6LinkLocal = "fe800000000000000000000000000001";

    private const string Ipv6LoopbackReject = "00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 ffffffff 00000001 00000000 00200200       lo";

    private static readonly string[] DownLinks = ["eth2", "wlan1"];

    private readonly string root = Directory.CreateTempSubdirectory("futo-net-").FullName;

    public NetworkLinksTests()
    {
        Link("enp5s0", "1", "up", "1");
        Link("enp6s0", "1", "down", "0");
        Link("wlp3s0", "1", "up", "1", wireless: true);
        Link("wlp4s0", "1", "down", "0", wireless: true);
        Link("tun0", "65534", "unknown", "1");
        Link("lo", "772", "unknown", "1");
    }

    public void Dispose() => Directory.Delete(root, true);

    public static TheoryData<string[], string[], bool> DefaultRoutes => new()
    {
        { [Ipv4Default("enp5s0", 100)], [], true },
        { [Ipv4Default("enp5s0", 4294967295), Ipv4Default("wlp3s0", 3000000000)], [], false },
        { [Ipv4Default("enp5s0", 2147483648), Ipv4Default("wlp3s0", 4294967295)], [], true },
        { [Ipv4Default("wlp3s0", 600)], [], false },
        { [Ipv4Default("enp6s0", 100)], [], false },
        { [Ipv4Route("enp5s0", "0001A8C0", "0001", 100, "00FFFFFF"), Ipv4Default("wlp3s0", 600)], [], false },
        { [Ipv4Default("enp5s0", 100), Ipv4Default("wlp3s0", 600)], [], true },
        { [Ipv4Default("wlp3s0", 300), Ipv4Default("enp5s0", 1024)], [], false },
        { [Ipv4Route("enp5s0", "00000000", "0003", 0, "00000080"), Ipv4Default("wlp3s0", 600)], [], false },
        { [Ipv4Default("enp5s0", 100), Ipv4Default("wlp3s0", 100)], [], false },
        { [], [Ipv6Default("enp5s0", 1024)], true },
        { [], [Ipv6Default("wlp3s0", 1024)], false },
        { [], [Ipv6LoopbackReject, Ipv6Default("enp5s0", 100), Ipv6LoopbackReject, Ipv6Default("wlp3s0", 1024)], false },
        { [], [Ipv6LoopbackReject, Ipv6Default("enp5s0", 100), Ipv6LoopbackReject, Ipv6Default("enp6s0", 1024)], true },
        { [], [Ipv6LoopbackReject, Ipv6Default("enp5s0", 100), Ipv6Route(Ipv6LinkLocal, "80", 0, "80200001", "enp5s0"), Ipv6LoopbackReject, Ipv6Default("enp5s0", 1024)], true },
        { [], [Ipv6LoopbackReject], false },
        { [Ipv4Default("enp5s0", 100)], [Ipv6LoopbackReject, Ipv6LoopbackReject], true },
        { [Ipv4Default("wlp3s0", 600)], [Ipv6Default("enp5s0", 100)], false },
        { [Ipv4Default("enp5s0", 100)], [Ipv6Default("wlp3s0", 600)], false },
        { [Ipv4Route("*", "00000000", "0201", 0, "00000000")], [Ipv6Default("enp5s0", 1024)], true },
        { [Ipv4Route("*", "00000000", "0201", 0, "00000000")], [Ipv6Default("wlp3s0", 1024)], false },
        { [Ipv4Default("wlp4s0", 300), Ipv4Default("enp5s0", 1024)], [], true },
        { [Ipv4Default("enp6s0", 100), Ipv4Default("wlp3s0", 600)], [], false },
        { [Ipv4Default("tun0", 50), Ipv4Default("enp5s0", 100)], [], false },
        { [Ipv4Default("wlp4s0", 100)], [Ipv6Default("enp5s0", 1024)], true },
        { [], [Ipv6Default("wlp4s0", 100), Ipv6Default("enp5s0", 1024)], true },
        { [], [Ipv6Default("enp6s0", 100), Ipv6Default("wlp3s0", 1024)], false },
    };

    public static TheoryData<string[], string[]> Ipv4Tables => new()
    {
        { [Ipv4Default("eth0", 600), Ipv4Default("eth1", 100)], ["eth1"] },
        { [Ipv4Default("eth1", 100), Ipv4Default("wlan0", 100), Ipv4Default("eth0", 600)], ["eth1", "wlan0"] },
        { [Ipv4Route("eth0", "00000000", "0002", 100, "00000000"), Ipv4Default("wlan0", 600)], ["wlan0"] },
        { [Ipv4Route("*", "00000000", "0201", 0, "00000000"), Ipv4Default("wlan0", 600)], ["wlan0"] },
        { [Ipv4Default("eth0", -1), Ipv4Default("wlan0", 600)], ["wlan0"] },
        { [Ipv4Route("eth0", "0001A8C0", "0001", 0, "00FFFFFF")], [] },
        { [Ipv4Default("wlan1", 100), Ipv4Default("eth0", 600)], ["eth0"] },
        { [Ipv4Default("eth2", 100), Ipv4Default("wlan0", 600)], ["wlan0"] },
        { [Ipv4Default("eth2", 100)], [] },
    };

    public static TheoryData<string[], string[]> Ipv6Tables => new()
    {
        { [Ipv6LoopbackReject, Ipv6Default("eth0", 1024), Ipv6LoopbackReject, Ipv6Default("wlan0", 600)], ["eth0", "wlan0"] },
        { [Ipv6Default("eth0", 100), Ipv6LoopbackReject, Ipv6Default("eth0", 1024)], ["eth0"] },
        { [Ipv6LoopbackReject], [] },
        { [Ipv6Route(AnyIpv6, "00", 1024, "00200201", "lo"), Ipv6Default("eth0", 1024)], ["eth0"] },
        { [Ipv6Route(AnyIpv6, "00", 0, "80200001", "wlan0"), Ipv6Default("eth0", 1024)], ["eth0"] },
        { [Ipv6Route(AnyIpv6, "00", 1024, "00000002", "wlan0"), Ipv6Default("eth0", 1024)], ["eth0"] },
        { [Ipv6Route("20010db8000000000000000000000000", "40", 100, "00000001", "eth0")], [] },
        { [Ipv6Default("wlan1", 100), Ipv6Default("eth0", 1024)], ["eth0"] },
        { [Ipv6Default("eth2", 100), Ipv6Default("wlan0", 1024)], ["wlan0"] },
    };

    [Theory]
    [MemberData(nameof(DefaultRoutes))]
    public void OnlyTheDefaultRoutesTheKernelPrefersCountAsEthernet(string[] ipv4Routes, string[] ipv6Routes, bool onEthernet)
    {
        File.WriteAllLines(RouteFile, [Header, .. ipv4Routes]);
        File.WriteAllLines(Ipv6RouteFile, ipv6Routes);

        Assert.Equal(onEthernet, NetworkLinks.DefaultRouteUsesEthernet(RouteFile, Ipv6RouteFile, SysClassNet));
    }

    [Fact]
    public void WithoutRouteTablesThereIsNoEthernet() =>
        Assert.False(NetworkLinks.DefaultRouteUsesEthernet(RouteFile, Ipv6RouteFile, SysClassNet));

    [Fact]
    public void AnUnreadableRouteTableMeansNoEthernetRatherThanAnError()
    {
        Assert.SkipWhen(Environment.UserName == "root", "root reads any file");
        File.WriteAllLines(RouteFile, [Header, Ipv4Default("enp5s0", 100)]);
        File.SetUnixFileMode(RouteFile, UnixFileMode.None);

        Assert.False(NetworkLinks.DefaultRouteUsesEthernet(RouteFile, Ipv6RouteFile, SysClassNet));
    }

    [Theory]
    [MemberData(nameof(Ipv4Tables))]
    public void TheLowestMetricUsableIpv4DefaultsOnLinksThatAreUpArePreferred(string[] routes, string[] preferred) =>
        Assert.Equal(preferred, NetworkLinks.PreferredIpv4DefaultInterfaces([Header, .. routes], IsUp));

    [Theory]
    [MemberData(nameof(Ipv6Tables))]
    public void EveryUsableIpv6DefaultOnALinkThatIsUpIsACandidate(string[] routes, string[] candidates) =>
        Assert.Equal(candidates, NetworkLinks.Ipv6DefaultInterfaces(routes, IsUp));

    private static bool IsUp(string name) => !DownLinks.Contains(name);

    private string RouteFile => Path.Combine(root, "route");

    private string Ipv6RouteFile => Path.Combine(root, "ipv6_route");

    private string SysClassNet => Path.Combine(root, "net");

    private static string Ipv4Default(string device, long metric) => Ipv4Route(device, "00000000", "0003", metric, "00000000");

    private static string Ipv4Route(string device, string destination, string flags, long metric, string mask) =>
        string.Create(CultureInfo.InvariantCulture, $"{device}\t{destination}\t0101A8C0\t{flags}\t0\t0\t{metric}\t{mask}\t0\t0\t0");

    private static string Ipv6Default(string device, uint metric) => Ipv6Route(AnyIpv6, "00", metric, "00000003", device);

    private static string Ipv6Route(string destination, string prefixLength, uint metric, string flags, string device) =>
        string.Create(CultureInfo.InvariantCulture, $"{destination} {prefixLength} {AnyIpv6} 00 {Ipv6LinkLocal} {metric:x8} 00000001 00000000 {flags} {device,8}");

    private void Link(string name, string type, string state, string carrier, bool wireless = false)
    {
        var link = Directory.CreateDirectory(Path.Combine(SysClassNet, name)).FullName;
        File.WriteAllText(Path.Combine(link, "type"), type + "\n");
        File.WriteAllText(Path.Combine(link, "operstate"), state + "\n");
        File.WriteAllText(Path.Combine(link, "carrier"), carrier + "\n");
        if (wireless)
        {
            Directory.CreateDirectory(Path.Combine(link, "wireless"));
        }
    }
}
