using System.Globalization;
using System.Reflection;
using System.Text.Json;

using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.YuccaApi;

public class YuccaApiClientTests
{
    [Fact]
    public void EveryBodyTheClientSendsOrReadsHasSourceGeneratedMetadata()
    {
        using var http = new HttpClient();
        var options = new ClientOptions(http).Json;

        var bodies = typeof(YuccaApiClient).GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(method => !method.IsSpecialName)
            .SelectMany(method => method.GetParameters().Where(parameter => parameter.Name == "body").Select(parameter => parameter.ParameterType).Append(method.ReturnType))
            .Select(type => type.IsGenericType && type.GetGenericTypeDefinition() == typeof(Task<>) ? type.GetGenericArguments()[0] : type)
            .Where(type => type != typeof(Task) && type.Name != "FileResponse")
            .Distinct()
            .ToList();

        Assert.NotEmpty(bodies);
        Assert.All(bodies, body => Assert.Equal(body, options.GetTypeInfo(body).Type));
    }

    [Fact]
    public async Task AHistoryCursorKeepsItsOffsetAndFractionalSeconds()
    {
        var http = new FakeHttp().Respond(500);
        var client = new YuccaApiClient(http.Client(), new Uri("https://api.example/api"));
        var cursor = new DateTimeOffset(2026, 11, 30, 9, 15, 30, TimeSpan.FromHours(2)).AddTicks(1_234_567);

        await Assert.ThrowsAsync<YuccaApiException>(() => client.ListMetricsHistoryAsync("repo-1", cursor, null, TestContext.Current.CancellationToken));

        Assert.Contains("cursor=2026-11-30T09%3A15%3A30.1234567%2B02%3A00", Assert.Single(http.Requests).Url.Query, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ABillingDayReadsAsTheSameDateUnderABuddhistCalendar()
    {
        var http = new FakeHttp().Respond(200, """{"periods":[{"periodStart":"2026-12-01T00:00:00Z","periodEnd":"2027-01-01T00:00:00Z","usage":[{"day":"2026-12-07","megabyteMonths":5}]}]}""");
        var client = new YuccaApiClient(http.Client(), new Uri("https://api.example/api"));
        var original = CultureInfo.CurrentCulture;
        CultureInfo.CurrentCulture = new CultureInfo("th-TH");

        try
        {
            var usage = await client.GetBillingUsageAsync(TestContext.Current.CancellationToken);

            Assert.Equal(new DateTime(2026, 12, 7), Assert.Single(Assert.Single(usage.Periods).Usage).Day.Date);
        }
        finally
        {
            CultureInfo.CurrentCulture = original;
        }
    }

    [Fact]
    public void ABillingDayWritesAsTheSameDateUnderABuddhistCalendar()
    {
        var original = CultureInfo.CurrentCulture;
        CultureInfo.CurrentCulture = new CultureInfo("th-TH");

        try
        {
            var json = JsonSerializer.Serialize(new Usage { Day = new DateTimeOffset(2026, 12, 7, 0, 0, 0, TimeSpan.Zero), MegabyteMonths = 5 });

            Assert.Contains("\"day\":\"2026-12-07\"", json, StringComparison.Ordinal);
        }
        finally
        {
            CultureInfo.CurrentCulture = original;
        }
    }

    [Fact]
    public void CommonLogValuesSentStraightToTheGeneratedClientHaveMetadata()
    {
        using var http = new HttpClient();
        var options = new ClientOptions(http).Json;
        var log = new SubmitStructuredLogRequestDto
        {
            Summary = "Backup finished",
            Data = new Dictionary<string, object> { ["price"] = 1.5m, ["ratio"] = 0.5f, ["id"] = Guid.Empty, ["at"] = DateTime.UnixEpoch, ["took"] = TimeSpan.FromSeconds(3), ["sizes"] = new[] { 1, 2 }, ["tags"] = new Dictionary<string, string> { ["a"] = "b" } },
        };

        var json = JsonSerializer.Serialize(log, options.GetTypeInfo<SubmitStructuredLogRequestDto>());

        Assert.Contains("\"price\":1.5", json, StringComparison.Ordinal);
        Assert.Contains("\"sizes\":[1,2]", json, StringComparison.Ordinal);
    }

    [Fact]
    public void ANeverExpiringApiTokenRequestSendsAnExplicitNullExpiry()
    {
        using var http = new HttpClient();
        var options = new ClientOptions(http).Json;

        var json = JsonSerializer.Serialize(new ApiTokenCreateRequestDto { Name = "cron", Scopes = ["metrics:write"], ExpiresAt = null }, options);

        Assert.Contains("\"expiresAt\":null", json, StringComparison.Ordinal);
    }

    [Fact]
    public void ANeverExpiringApiTokenRotationSendsAnExplicitNullExpiry()
    {
        using var http = new HttpClient();
        var options = new ClientOptions(http).Json;

        var json = JsonSerializer.Serialize(new ApiTokenRotateRequestDto { ExpiresAt = null }, options);

        Assert.Contains("\"expiresAt\":null", json, StringComparison.Ordinal);
    }

    [Fact]
    public void OtherNullPropertiesAreStillLeftOut()
    {
        using var http = new HttpClient();
        var options = new ClientOptions(http).Json;

        var json = JsonSerializer.Serialize(new DeviceFlowPollRequestDto { DeviceCode = "code" }, options);

        Assert.DoesNotContain("null", json, StringComparison.Ordinal);
    }

    private sealed class ClientOptions(HttpClient http) : YuccaApiClient(http)
    {
        public JsonSerializerOptions Json => JsonSerializerSettings;
    }
}
