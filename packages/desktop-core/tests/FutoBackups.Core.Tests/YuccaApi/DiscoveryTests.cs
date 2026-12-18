using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.YuccaApi;

public class DiscoveryTests
{
    private static readonly Uri WellKnown = new("https://meta.futo.cloud/.well-known/yucca.json");

    private const string PlacedMeta = """
        {
          "api_root": "https://api.example/api",
          "config": { "restic_pack_size_mib": 16, "connections_math": "16" },
          "default_site": "father",
          "sites": [
            {
              "code": "father",
              "display_name": "Father",
              "description": "",
              "rest_url": "https://father.example",
              "default_cluster": "ceph-1",
              "site_config": { "connections_math": "min(16, cores * 2)" },
              "clusters": [
                { "code": "ceph-1", "display_name": "Ceph 1", "cluster_config": {} },
                { "code": "ceph-2", "display_name": "Ceph 2", "cluster_config": { "restic_pack_size_mib": 64, "connections_math": "4" } }
              ]
            },
            {
              "code": "mother",
              "display_name": "Mother",
              "description": "",
              "rest_url": "https://mother.example",
              "default_cluster": "ceph-3",
              "site_config": { "restic_pack_size_mib": 0, "connections_math": 8 },
              "clusters": [{ "code": "ceph-3", "display_name": "Ceph 3", "cluster_config": { "restic_pack_size_mib": 1.5 } }]
            }
          ]
        }
        """;

    private static Discovery Discovery(FakeHttp http) => new(http.Client(), [TimeSpan.Zero, TimeSpan.Zero], (_, _) => Task.CompletedTask);

    [Fact]
    public async Task AWellKnownDocumentResolvesThroughTheMetaDocument()
    {
        var http = new FakeHttp()
            .Respond(200, new { meta_url = "https://meta.futo.cloud/api/meta" })
            .Respond(200, new { api_root = "https://api.futo.cloud/api", config = new { restic_pack_size_mib = 32, connections_math = "12" } });

        var server = await Discovery(http).ResolveAsync(WellKnown, TestContext.Current.CancellationToken);

        Assert.Equal(new ServerInfo(new Uri("https://api.futo.cloud/api"), 32, "12"), server);
        Assert.Equal(2, http.Requests.Count);
    }

    [Fact]
    public async Task AMetaDocumentWithoutConfigUsesTheDefaults() =>
        Assert.Equal(new ServerInfo(new Uri("https://api.example/api"), 16, "16"), await Discovery(new FakeHttp().Respond(200, new { api_root = "https://api.example/api" })).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

    [Fact]
    public async Task AMetaDocumentKeepsItsSitesAndTheirClusters()
    {
        var server = await Discovery(new FakeHttp().Respond(200, PlacedMeta)).ResolveAsync(WellKnown, TestContext.Current.CancellationToken);

        Assert.Equal(["father", "mother"], server.Sites.Select(site => site.Code));
        Assert.Equal(["ceph-1", "ceph-2"], server.Sites[0].Clusters.Select(cluster => cluster.Code));
        Assert.Equal(new ServerConfigOverrides(ConnectionsMath: "min(16, cores * 2)"), server.Sites[0].Config);
        Assert.Equal(new ServerConfigOverrides(64, "4"), server.Sites[0].Clusters[1].Config);
    }

    [Theory]
    [InlineData(null, null, 16, "16")]
    [InlineData("father", null, 16, "min(16, cores * 2)")]
    [InlineData("father", "ceph-1", 16, "min(16, cores * 2)")]
    [InlineData("father", "ceph-2", 64, "4")]
    [InlineData("father", "ceph-9", 16, "min(16, cores * 2)")]
    [InlineData("atlantis", "ceph-2", 16, "16")]
    [InlineData(null, "ceph-2", 16, "16")]
    public async Task ARepositoryTakesTheGlobalThenItsSiteThenItsClusterSettings(string? site, string? cluster, int packSize, string connections)
    {
        var server = await Discovery(new FakeHttp().Respond(200, PlacedMeta)).ResolveAsync(WellKnown, TestContext.Current.CancellationToken);

        Assert.Equal(new ServerConfig(packSize, connections), server.ConfigFor(site, cluster));
    }

    [Fact]
    public async Task AnUnusableSiteOverrideIsIgnored()
    {
        var server = await Discovery(new FakeHttp().Respond(200, PlacedMeta)).ResolveAsync(WellKnown, TestContext.Current.CancellationToken);

        Assert.Equal(new ServerConfig(16, "16"), server.ConfigFor("mother", "ceph-3"));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task APackSizeBelowOneFallsBackToTheDefault(int packSize)
    {
        var server = await Discovery(new FakeHttp().Respond(200, new { api_root = "https://api.example/api", config = new { restic_pack_size_mib = packSize } })).ResolveAsync(WellKnown, TestContext.Current.CancellationToken);

        Assert.Equal(16, server.ResticPackSizeMiB);
    }

    [Theory]
    [InlineData("http://example.com/.well-known/yucca.json")]
    [InlineData("http://192.168.1.10/.well-known/yucca.json")]
    public async Task ANonLoopbackPlainHttpServerIsRejectedBeforeAnyRequest(string url)
    {
        var http = new FakeHttp();

        var error = await Assert.ThrowsAsync<DiscoveryException>(() => Discovery(http).ResolveAsync(new Uri(url), TestContext.Current.CancellationToken));

        Assert.Equal(DiscoveryProblem.Insecure, error.Problem);
        Assert.Empty(http.Requests);
    }

    [Theory]
    [InlineData("http://localhost:3020/api/meta")]
    [InlineData("http://127.0.0.1:3020/api/meta")]
    public async Task ALoopbackPlainHttpServerIsAllowed(string url)
    {
        var server = await Discovery(new FakeHttp().Respond(200, new { api_root = "http://localhost:3020/api" })).ResolveAsync(new Uri(url), TestContext.Current.CancellationToken);

        Assert.Equal("http", server.ApiRoot.Scheme);
    }

    [Fact]
    public async Task APlainHttpMetaUrlIsRejectedBeforeFollowingIt()
    {
        var http = new FakeHttp().Respond(200, new { meta_url = "http://evil.example/meta" });

        var error = await Assert.ThrowsAsync<DiscoveryException>(() => Discovery(http).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

        Assert.Equal(DiscoveryProblem.Insecure, error.Problem);
        Assert.Single(http.Requests);
    }

    [Fact]
    public async Task APlainHttpApiRootIsRejected()
    {
        var error = await Assert.ThrowsAsync<DiscoveryException>(() => Discovery(new FakeHttp().Respond(200, new { api_root = "http://api.example/api" })).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

        Assert.Equal(DiscoveryProblem.Insecure, error.Problem);
    }

    [Fact]
    public async Task AMissingDiscoveryDocumentIsNotAServer()
    {
        var error = await Assert.ThrowsAsync<DiscoveryException>(() => Discovery(new FakeHttp().Respond(404)).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

        Assert.Equal(DiscoveryProblem.NotAServer, error.Problem);
    }

    [Fact]
    public async Task ADocumentWithNeitherApiRootNorMetaUrlIsNotAServer()
    {
        var error = await Assert.ThrowsAsync<DiscoveryException>(() => Discovery(new FakeHttp().Respond(200, new { other = 1 })).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

        Assert.Equal(DiscoveryProblem.NotAServer, error.Problem);
    }

    [Fact]
    public async Task MalformedJsonIsAnUnexpectedResponse() =>
        await Assert.ThrowsAsync<UnexpectedResponseException>(() => Discovery(new FakeHttp().Respond(200, "{not json")).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

    [Fact]
    public async Task AServerErrorCarriesItsStatusAndIsNotRetried()
    {
        var http = new FakeHttp().Respond(503);

        var error = await Assert.ThrowsAsync<YuccaApiException>(() => Discovery(http).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

        Assert.Equal(503, error.StatusCode);
        Assert.Single(http.Requests);
    }

    [Fact]
    public async Task AnUnreachableServerIsRetriedTwiceBeforeFailing()
    {
        var http = new FakeHttp()
            .Throw(new HttpRequestException(HttpRequestError.ConnectionError))
            .Throw(new HttpRequestException(HttpRequestError.ConnectionError))
            .Respond(200, new { api_root = "https://api.example/api" });

        await Discovery(http).ResolveAsync(WellKnown, TestContext.Current.CancellationToken);

        Assert.Equal(3, http.Requests.Count);
    }

    [Fact]
    public async Task AServerStillUnreachableAfterTheRetriesFails()
    {
        var http = new FakeHttp()
            .Throw(new HttpRequestException(HttpRequestError.ConnectionError))
            .Throw(new HttpRequestException(HttpRequestError.ConnectionError))
            .Throw(new HttpRequestException(HttpRequestError.ConnectionError));

        var error = await Assert.ThrowsAsync<HttpRequestException>(() => Discovery(http).ResolveAsync(WellKnown, TestContext.Current.CancellationToken));

        Assert.Equal(HttpRequestError.ConnectionError, error.HttpRequestError);
        Assert.Equal(3, http.Requests.Count);
    }
}
