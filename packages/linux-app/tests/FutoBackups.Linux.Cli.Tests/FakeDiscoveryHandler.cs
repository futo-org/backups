using System.Net;

using FutoBackups.Core.State;

namespace FutoBackups.Linux.Cli.Tests;

internal sealed class FakeDiscoveryHandler(HttpStatusCode status, string body = """{"api_root":"https://api.example.test"}""") : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        Assert.Equal(HttpMethod.Get, request.Method);
        Assert.Equal(AppConfig.ProductionServerUrl, request.RequestUri);
        Assert.Equal(Uri.UriSchemeHttps, request.RequestUri!.Scheme);
        return Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body) });
    }
}
