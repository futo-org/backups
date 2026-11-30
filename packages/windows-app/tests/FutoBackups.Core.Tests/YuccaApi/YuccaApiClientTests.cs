using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.YuccaApi;

public class YuccaApiClientTests
{
    [Fact]
    public async Task AHistoryCursorKeepsItsOffsetAndFractionalSeconds()
    {
        var http = new FakeHttp().Respond(500);
        var client = new YuccaApiClient(http.Client(), new Uri("https://api.example/api"));
        var cursor = new DateTimeOffset(2026, 11, 30, 9, 15, 30, TimeSpan.FromHours(2)).AddTicks(1_234_567);

        await Assert.ThrowsAsync<YuccaApiException>(() => client.ListMetricsHistoryAsync("repo-1", cursor, null, TestContext.Current.CancellationToken));

        Assert.Contains("cursor=2026-11-30T09%3A15%3A30.1234567%2B02%3A00", Assert.Single(http.Requests).Url.Query, StringComparison.Ordinal);
    }
}
