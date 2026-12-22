using FutoBackups.Core.Api;
using FutoBackups.Core.Restic;

namespace FutoBackups.Core.Tests.Api;

public sealed class ClientHeadersTests
{
    [Theory]
    [InlineData("linux-cli", "1.4.0-rc.1+build_7", "x-host-app:linux-cli,x-host-version:1.4.0-rc.1+build_7")]
    [InlineData("my app", "1,2:3", "x-host-app:my-app,x-host-version:1-2-3")]
    [InlineData("linux", "1.0\r\nx-evil: 1", "x-host-app:linux,x-host-version:1.0--x-evil--1")]
    public void AValueCannotAddASecondHeader(string app, string version, string expected) => Assert.Equal(expected, new ClientHeaders(app, version).ProxySetting);

    [Fact]
    public void TheApiGetsTheSameHeaders()
    {
        using var http = new HttpClient();

        new ClientHeaders("windows", "1.4.0").AddTo(http);

        Assert.Equal(["windows"], http.DefaultRequestHeaders.GetValues("x-host-app"));
        Assert.Equal(["1.4.0"], http.DefaultRequestHeaders.GetValues("x-host-version"));
    }

    [Fact]
    public void EveryProxyGetsTheHeadersAndAnyFreePort()
    {
        var start = new ResticProxyCommand("restic-proxy", [], new ClientHeaders("windows", "1.4.0")).Prepare();

        Assert.Equal("x-host-app:windows,x-host-version:1.4.0", start.Environment["RESTIC_PROXY_HEADERS"]);
        Assert.Equal("0", start.Environment["RESTIC_PROXY_PORT"]);
    }
}
