using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Xml;
using System.Xml.Linq;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.S3;

public enum S3Error
{
    AccessDenied,
    BucketNotFound,
    WrongRegion,
    Http,
    InvalidResponse,
    NotDeleted,
}

public sealed class S3Exception(S3Error error, int? status = null, string? key = null, string? code = null, Exception? inner = null)
    : Exception(MessageFor(error, status, key, code), inner)
{
    public S3Error Error { get; } = error;

    public int? Status { get; } = status;

    public string? Code { get; } = code;

    private static string MessageFor(S3Error error, int? status, string? key, string? code) => error switch
    {
        S3Error.AccessDenied => Text.S3AccessDenied,
        S3Error.BucketNotFound => Text.S3BucketNotFound,
        S3Error.WrongRegion => Text.S3WrongRegion,
        S3Error.Http when status is >= 500 or 408 or 429 => string.Format(CultureInfo.CurrentCulture, Text.S3ReturnedErrorTryLater, status),
        S3Error.Http => string.Format(CultureInfo.CurrentCulture, Text.S3ReturnedError, status),
        S3Error.NotDeleted => string.Format(CultureInfo.CurrentCulture, Text.S3NotDeleted, key, code),
        _ => Text.S3InvalidResponse,
    };
}

public sealed record S3Repository(string Id, string? Name, string? ConnectionType);

public sealed record S3ListPage(IReadOnlyList<string> Prefixes, IReadOnlyList<string> Keys, bool IsTruncated)
{
    public string? StartAfter(string? delimiter)
    {
        var last = Keys.Concat(Prefixes).Max(StringComparer.Ordinal);
        if (last is null || delimiter is not { Length: 1 } || !last.EndsWith(delimiter, StringComparison.Ordinal)) return last;
        return last[..^1] + (char)(delimiter[0] + 1);
    }

    public S3ListPage Within(string prefix) => this with
    {
        Prefixes = Prefixes.Where(listed => listed.StartsWith(prefix, StringComparison.Ordinal) && listed != prefix).ToList(),
        Keys = Keys.Where(key => key.StartsWith(prefix, StringComparison.Ordinal)).ToList(),
    };
}

public interface IS3Storage
{
    Task CheckAsync(CancellationToken cancellation = default);

    Task<IReadOnlyList<S3Repository>> ListRepositoriesAsync(CancellationToken cancellation = default);

    Task WriteMetadataAsync(string repositoryId, string name, string connectionType, CancellationToken cancellation = default);

    Task DeleteRepositoryAsync(string repositoryId, CancellationToken cancellation = default);
}

public static class S3Metadata
{
    public const string NameKey = "name";
    public const string ConnectionTypeKey = "connectionType";

    public static string Merge(string? existing, string name, string connectionType)
    {
        var merged = ParseObject(existing) ?? [];
        merged[NameKey] = name;
        merged[ConnectionTypeKey] = connectionType;
        return merged.ToJsonString();
    }

    public static (string? Name, string? ConnectionType) Read(string? json)
    {
        var parsed = ParseObject(json);
        return (TextOf(parsed?[NameKey]), TextOf(parsed?[ConnectionTypeKey]));
    }

    private static JsonObject? ParseObject(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            return JsonNode.Parse(json) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string? TextOf(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<string>(out var text) && text.Length > 0 ? text : null;
}

public static class S3Xml
{
    public static S3ListPage ParseList(string xml)
    {
        XElement root;
        try
        {
            root = ParseKeepingCarriageReturns(xml).Root is { Name.LocalName: "ListBucketResult" } parsed ? parsed : throw new S3Exception(S3Error.InvalidResponse);
        }
        catch (XmlException error)
        {
            throw new S3Exception(S3Error.InvalidResponse, inner: error);
        }

        var prefixes = Children(root, "CommonPrefixes").Select(prefix => Value(prefix, "Prefix")).OfType<string>().ToList();
        var keys = Children(root, "Contents").Select(content => Value(content, "Key")).OfType<string>().ToList();
        var truncated = string.Equals(Value(root, "IsTruncated")?.Trim(), "true", StringComparison.Ordinal);
        if (truncated && prefixes.Count == 0 && keys.Count == 0) throw new S3Exception(S3Error.InvalidResponse);
        return new S3ListPage(prefixes, keys, truncated);
    }

    public static string? ErrorCode(string body)
    {
        try
        {
            return body.Length > 0 && XDocument.Parse(body).Root is { Name.LocalName: "Error" } root ? Value(root, "Code") : null;
        }
        catch (XmlException)
        {
            return null;
        }
    }

    private static XDocument ParseKeepingCarriageReturns(string xml)
    {
        using var reader = new XmlTextReader(new StringReader(xml)) { Normalization = false, DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null };
        return XDocument.Load(reader, LoadOptions.PreserveWhitespace);
    }

    private static IEnumerable<XElement> Children(XElement parent, string name) => parent.Elements().Where(element => element.Name.LocalName == name);

    private static string? Value(XElement parent, string name) => Children(parent, name).FirstOrDefault()?.Value;
}

public sealed class S3Client(S3Storage storage, string secretAccessKey, HttpClient http, Func<DateTimeOffset> now, int? pageSize = null) : IS3Storage
{
    private const int DeleteParallelism = 16;
    private static readonly string[] RegionErrorCodes = ["PermanentRedirect", "AuthorizationHeaderMalformed", "IllegalLocationConstraintException", "InvalidRegionName"];

    private readonly S3Credentials credentials = new(storage.AccessKeyId, secretAccessKey);

    public async Task CheckAsync(CancellationToken cancellation = default) => await ListAsync(storage.ListPrefix, null, null, 1, cancellation);

    public async Task<IReadOnlyList<S3Repository>> ListRepositoriesAsync(CancellationToken cancellation = default)
    {
        var ids = new List<string>();
        await ForEachPageAsync(storage.ListPrefix, "/", page => ids.AddRange(page.Prefixes
            .Select(prefix => prefix[storage.ListPrefix.Length..].TrimEnd('/'))
            .Where(id => id.Length > 0 && !id.Contains('/', StringComparison.Ordinal))), cancellation);

        var repositories = await Task.WhenAll(ids.Distinct(StringComparer.Ordinal).Select(async id =>
        {
            var (name, connectionType) = S3Metadata.Read(await GetObjectAsync(storage.MetadataKey(id), cancellation));
            return new S3Repository(id, name, connectionType);
        }));
        return repositories;
    }

    public async Task WriteMetadataAsync(string repositoryId, string name, string connectionType, CancellationToken cancellation = default)
    {
        var key = storage.MetadataKey(repositoryId);
        var merged = S3Metadata.Merge(await GetObjectAsync(key, cancellation), name, connectionType);
        using var response = await SendAsync(HttpMethod.Put, key, [], Encoding.UTF8.GetBytes(merged), cancellation);
        await EnsureSuccessAsync(response, cancellation);
    }

    public async Task DeleteRepositoryAsync(string repositoryId, CancellationToken cancellation = default)
    {
        if (repositoryId.Length == 0 || repositoryId.Contains('/', StringComparison.Ordinal)) throw new EngineException(EngineError.NoRepository);
        var prefix = storage.RepositoryPrefix(repositoryId);
        var keys = new List<string>();
        await ForEachPageAsync(prefix, null, page => keys.AddRange(page.Keys), cancellation);

        await Parallel.ForEachAsync(keys, new ParallelOptions { MaxDegreeOfParallelism = DeleteParallelism, CancellationToken = cancellation }, async (key, token) =>
        {
            using var response = await SendAsync(HttpMethod.Delete, key, [], null, token);
            if (response.IsSuccessStatusCode || response.StatusCode == HttpStatusCode.NotFound) return;
            var status = (int)response.StatusCode;
            var code = S3Xml.ErrorCode(await response.Content.ReadAsStringAsync(token));
            throw status is 401 or 403 ? new S3Exception(S3Error.AccessDenied, status) : new S3Exception(S3Error.NotDeleted, status, key, code ?? status.ToString(CultureInfo.InvariantCulture));
        });
    }

    private async Task ForEachPageAsync(string prefix, string? delimiter, Action<S3ListPage> onPage, CancellationToken cancellation)
    {
        string? startAfter = null;
        while (true)
        {
            var page = await ListAsync(prefix, delimiter, startAfter, pageSize, cancellation);
            onPage(page.Within(prefix));
            if (!page.IsTruncated) return;
            var next = page.StartAfter(delimiter);
            if (string.CompareOrdinal(next, startAfter) <= 0) throw new S3Exception(S3Error.InvalidResponse);
            startAfter = next;
        }
    }

    internal async Task<S3ListPage> ListAsync(string prefix, string? delimiter, string? startAfter, int? maxKeys, CancellationToken cancellation)
    {
        var query = new List<KeyValuePair<string, string>> { new("list-type", "2"), new("prefix", prefix) };
        if (delimiter is not null) query.Add(new("delimiter", delimiter));
        if (startAfter is not null) query.Add(new("start-after", startAfter));
        if (maxKeys is { } max) query.Add(new("max-keys", max.ToString(CultureInfo.InvariantCulture)));
        using var response = await SendAsync(HttpMethod.Get, null, query, null, cancellation);
        await EnsureSuccessAsync(response, cancellation);
        return S3Xml.ParseList(await response.Content.ReadAsStringAsync(cancellation));
    }

    private async Task<string?> GetObjectAsync(string key, CancellationToken cancellation)
    {
        using var response = await SendAsync(HttpMethod.Get, key, [], null, cancellation);
        if (response.StatusCode == HttpStatusCode.NotFound && S3Xml.ErrorCode(await response.Content.ReadAsStringAsync(cancellation)) != "NoSuchBucket") return null;
        await EnsureSuccessAsync(response, cancellation);
        return await response.Content.ReadAsStringAsync(cancellation);
    }

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string? key, IReadOnlyList<KeyValuePair<string, string>> query, byte[]? body, CancellationToken cancellation)
    {
        var endpoint = storage.EndpointUri;
        var path = endpoint.AbsolutePath.TrimEnd('/') + "/" + S3Signer.Encode(storage.Bucket) + (key is null ? string.Empty : "/" + S3Signer.Encode(key, keepSlashes: true));
        var canonicalQuery = S3Signer.CanonicalQuery(query);
        var url = new Uri($"{endpoint.Scheme}://{endpoint.Authority}{path}{(canonicalQuery.Length > 0 ? "?" + canonicalQuery : string.Empty)}");
        var payloadHash = body is null ? S3Signer.EmptyPayloadHash : S3Signer.Hash(body);
        var signedAt = now();
        var amzDate = S3Signer.AmzDate(signedAt);
        var headers = new Dictionary<string, string>
        {
            ["host"] = url.IsDefaultPort ? url.Host : $"{url.Host}:{url.Port}",
            ["x-amz-content-sha256"] = payloadHash,
            ["x-amz-date"] = amzDate,
        };
        using var request = new HttpRequestMessage(method, url);
        request.Headers.TryAddWithoutValidation("x-amz-content-sha256", payloadHash);
        request.Headers.TryAddWithoutValidation("x-amz-date", amzDate);
        request.Headers.TryAddWithoutValidation("Authorization", S3Signer.Authorization(new S3SigningRequest(method.Method, path, query, headers, payloadHash), credentials, storage.SigningRegion, signedAt));
        if (body is not null)
        {
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
        }

        return await http.SendAsync(request, cancellation);
    }

    private static async Task EnsureSuccessAsync(HttpResponseMessage response, CancellationToken cancellation)
    {
        if (response.IsSuccessStatusCode) return;
        var status = (int)response.StatusCode;
        var code = S3Xml.ErrorCode(await response.Content.ReadAsStringAsync(cancellation));
        if (status == 301 || (code is not null && RegionErrorCodes.Contains(code))) throw new S3Exception(S3Error.WrongRegion, status, code: code);
        throw status switch
        {
            401 or 403 => new S3Exception(S3Error.AccessDenied, status, code: code),
            404 when code is null or "NoSuchBucket" => new S3Exception(S3Error.BucketNotFound, status, code: code),
            _ => new S3Exception(S3Error.Http, status, code: code),
        };
    }
}
