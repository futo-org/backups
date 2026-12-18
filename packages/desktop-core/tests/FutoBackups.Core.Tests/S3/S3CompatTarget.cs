using System.Text;
using System.Text.Json;

using FutoBackups.Core.S3;

namespace FutoBackups.Core.Tests.S3;

public sealed record S3CompatTarget(string Name, string Endpoint, string? Region, string AccessKeyId, string SecretAccessKey, bool InsecureTls = false)
{
    public const string Variable = "S3_COMPAT_TARGETS";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public string SigningRegion => string.IsNullOrEmpty(Region) ? "us-east-1" : Region;

    public static IReadOnlyList<S3CompatTarget>? Configured(string? json)
    {
        if (json is null) return null;
        List<S3CompatTarget>? targets;
        try
        {
            targets = JsonSerializer.Deserialize<List<S3CompatTarget>>(json, Json);
        }
        catch (JsonException error)
        {
            throw new InvalidOperationException($"{Variable} is not a JSON list of targets.", error);
        }

        if (targets is not { Count: > 0 }) throw new InvalidOperationException($"{Variable} lists no targets.");
        if (targets.Any(target => target is null || string.IsNullOrEmpty(target.Name) || string.IsNullOrEmpty(target.Endpoint) || string.IsNullOrEmpty(target.AccessKeyId) || string.IsNullOrEmpty(target.SecretAccessKey)))
        {
            throw new InvalidOperationException($"Every target in {Variable} needs a name, endpoint, accessKeyId and secretAccessKey.");
        }

        if (targets.Select(target => target.Name).Distinct(StringComparer.Ordinal).Count() != targets.Count) throw new InvalidOperationException($"Target names in {Variable} must be unique.");
        return targets;
    }
}

public sealed class S3CompatBucket(S3CompatTarget target, string name, HttpClient http) : IAsyncDisposable
{
    public string Name { get; } = name;

    public static async Task<S3CompatBucket> CreateAsync(S3CompatTarget target, HttpClient http, CancellationToken cancellation)
    {
        var bucket = new S3CompatBucket(target, $"futo-compat-{Guid.NewGuid().ToString("N")[..12]}", http);
        var location = target.SigningRegion == "us-east-1"
            ? null
            : Encoding.UTF8.GetBytes($"<CreateBucketConfiguration><LocationConstraint>{target.SigningRegion}</LocationConstraint></CreateBucketConfiguration>");
        using var response = await bucket.SendAsync(HttpMethod.Put, null, [], location, cancellation);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException($"Creating {bucket.Name} on {target.Name} failed with {(int)response.StatusCode}: {await response.Content.ReadAsStringAsync(cancellation)}");
        }

        return bucket;
    }

    public async Task PutAsync(string key, string text, CancellationToken cancellation)
    {
        using var response = await SendAsync(HttpMethod.Put, key, [], Encoding.UTF8.GetBytes(text), cancellation);
        response.EnsureSuccessStatusCode();
    }

    public async Task<string?> GetAsync(string key, CancellationToken cancellation)
    {
        using var response = await SendAsync(HttpMethod.Get, key, [], null, cancellation);
        if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync(cancellation);
    }

    public async Task<IReadOnlyList<string>> KeysAsync(string prefix, CancellationToken cancellation)
    {
        var keys = new List<string>();
        string? startAfter = null;
        while (true)
        {
            var query = new List<KeyValuePair<string, string>> { new("list-type", "2"), new("prefix", prefix) };
            if (startAfter is not null) query.Add(new("start-after", startAfter));
            using var response = await SendAsync(HttpMethod.Get, null, query, null, cancellation);
            response.EnsureSuccessStatusCode();
            var page = S3Xml.ParseList(await response.Content.ReadAsStringAsync(cancellation));
            keys.AddRange(page.Keys.Where(key => key.StartsWith(prefix, StringComparison.Ordinal)));
            if (!page.IsTruncated) return keys;
            var next = page.StartAfter(null);
            if (string.CompareOrdinal(next, startAfter) <= 0) throw new InvalidOperationException($"Listing {Name} on {target.Name} returned a truncated page that does not move past {startAfter ?? "the start"}.");
            startAfter = next;
        }
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var key in await KeysAsync(string.Empty, CancellationToken.None))
        {
            using var deleted = await SendAsync(HttpMethod.Delete, key, [], null, CancellationToken.None);
            EnsureGone(deleted);
        }

        if (await KeysAsync(string.Empty, CancellationToken.None) is { Count: > 0 } left)
        {
            throw new InvalidOperationException($"{Name} on {target.Name} still holds {left.Count} objects after they were all deleted.");
        }

        using var response = await SendAsync(HttpMethod.Delete, null, [], null, CancellationToken.None);
        EnsureGone(response);
    }

    private static void EnsureGone(HttpResponseMessage response)
    {
        if (response.StatusCode != System.Net.HttpStatusCode.NotFound)
        {
            response.EnsureSuccessStatusCode();
        }
    }

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string? key, IReadOnlyList<KeyValuePair<string, string>> query, byte[]? body, CancellationToken cancellation)
    {
        var endpoint = new Uri(target.Endpoint);
        var path = "/" + S3Signer.Encode(Name) + (key is null ? string.Empty : "/" + S3Signer.Encode(key, keepSlashes: true));
        var canonicalQuery = S3Signer.CanonicalQuery(query);
        var url = new Uri($"{endpoint.Scheme}://{endpoint.Authority}{path}{(canonicalQuery.Length > 0 ? "?" + canonicalQuery : string.Empty)}");
        var payloadHash = body is null ? S3Signer.EmptyPayloadHash : S3Signer.Hash(body);
        var signedAt = DateTimeOffset.UtcNow;
        var headers = new Dictionary<string, string>
        {
            ["host"] = url.IsDefaultPort ? url.Host : $"{url.Host}:{url.Port}",
            ["x-amz-content-sha256"] = payloadHash,
            ["x-amz-date"] = S3Signer.AmzDate(signedAt),
        };
        using var request = new HttpRequestMessage(method, url);
        request.Headers.TryAddWithoutValidation("x-amz-content-sha256", payloadHash);
        request.Headers.TryAddWithoutValidation("x-amz-date", headers["x-amz-date"]);
        request.Headers.TryAddWithoutValidation(
            "Authorization",
            S3Signer.Authorization(new S3SigningRequest(method.Method, path, query, headers, payloadHash), new S3Credentials(target.AccessKeyId, target.SecretAccessKey), target.SigningRegion, signedAt));
        if (body is not null) request.Content = new ByteArrayContent(body);
        return await http.SendAsync(request, cancellation);
    }
}
