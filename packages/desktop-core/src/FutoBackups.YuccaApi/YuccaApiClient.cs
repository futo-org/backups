using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;

namespace FutoBackups.YuccaApi;

public partial class YuccaApiClient
{
    private readonly Uri? apiRoot;
    private readonly string? accessToken;

    public YuccaApiClient(HttpClient httpClient, Uri apiRoot, string? accessToken = null)
        : this(httpClient)
    {
        this.apiRoot = apiRoot;
        this.accessToken = accessToken;
    }

    static partial void UpdateJsonSerializerSettings(JsonSerializerOptions settings)
    {
        settings.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
        settings.TypeInfoResolver = YuccaJsonContext.Default.WithAddedModifier(SendNullApiTokenExpiry);
    }

    // The server requires expiresAt and reads null as "never expires", so it must survive WhenWritingNull.
    private static void SendNullApiTokenExpiry(JsonTypeInfo info)
    {
        if (info.Type != typeof(ApiTokenCreateRequestDto) && info.Type != typeof(ApiTokenRotateRequestDto))
        {
            return;
        }

        foreach (var property in info.Properties.Where(property => property.Name == "expiresAt"))
        {
            property.ShouldSerialize = static (_, _) => true;
        }
    }

    partial void PrepareRequest(HttpClient client, HttpRequestMessage request, StringBuilder urlBuilder)
    {
        if (apiRoot is not null)
        {
            urlBuilder.Insert(0, apiRoot.AbsoluteUri.TrimEnd('/') + "/");
        }
    }

    partial void PrepareRequest(HttpClient client, HttpRequestMessage request, string url)
    {
        if (accessToken is not null)
        {
            request.Headers.TryAddWithoutValidation("Cookie", $"yucca-access-token={accessToken}");
        }
    }
}
