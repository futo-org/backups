using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Xml;

using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Tests.S3;

public class S3ClientTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-11-25T12:00:00Z", CultureInfo.InvariantCulture);

    private static S3Client Client(FakeHttp http, S3Storage? storage = null) => new(storage ?? EngineFixture.S3Storage, "secret", http.Client(), () => Now);

    private static string ListXml(IEnumerable<string> prefixes, IEnumerable<string>? keys = null, bool truncated = false) =>
        $"""
        <?xml version="1.0" encoding="UTF-8"?>
        <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <Name>bucket</Name>
          <IsTruncated>{(truncated ? "true" : "false")}</IsTruncated>
          {(truncated ? "<NextContinuationToken>backups/</NextContinuationToken>" : string.Empty)}
          {string.Concat((keys ?? []).Select(key => $"<Contents><Key>{key}</Key><Size>1</Size></Contents>"))}
          {string.Concat(prefixes.Select(prefix => $"<CommonPrefixes><Prefix>{prefix}</Prefix></CommonPrefixes>"))}
        </ListBucketResult>
        """;

    private static string ErrorXml(string code) => $"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Error><Code>{code}</Code><Message>m</Message></Error>";

    [Fact]
    public void ParsesATruncatedListPage()
    {
        var page = S3Xml.ParseList(ListXml(["backups/a/", "backups/b/"], ["backups/readme"], truncated: true));

        Assert.Equal(["backups/a/", "backups/b/"], page.Prefixes);
        Assert.Equal(["backups/readme"], page.Keys);
        Assert.True(page.IsTruncated);
    }

    [Fact]
    public void TheLastListPageIsNotTruncated() => Assert.False(S3Xml.ParseList(ListXml(["backups/a/"])).IsTruncated);

    [Fact]
    public void TheNextPageStartsPastTheLastFolderOrAfterTheLastKey()
    {
        Assert.Equal("backups/b0", new S3ListPage(["backups/a/", "backups/b/"], ["backups/a.txt"], true).StartAfter("/"));
        Assert.Equal("backups/readme", new S3ListPage(["backups/a/"], ["backups/readme"], true).StartAfter("/"));
        Assert.Equal("backups/b/config", new S3ListPage([], ["backups/a/x", "backups/b/config"], true).StartAfter(null));
    }

    [Fact]
    public void APageKeepsOnlyWhatIsInsideThePrefix()
    {
        var page = new S3ListPage(["backups/", "backups/a/", "backupsx/b/"], ["backups/readme", "other/key"], false).Within("backups/");

        Assert.Equal(["backups/a/"], page.Prefixes);
        Assert.Equal(["backups/readme"], page.Keys);
    }

    [Theory]
    [InlineData("not xml")]
    [InlineData("<Other />")]
    [InlineData("<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>")]
    public void AnUnreadableListIsAnInvalidResponse(string xml) => Assert.Equal(S3Error.InvalidResponse, Assert.Throws<S3Exception>(() => S3Xml.ParseList(xml)).Error);

    [Fact]
    public async Task ListingPagesPastTheLastFolderAndReadsEachRepositorysMetadata()
    {
        var http = new FakeHttp()
            .Respond(200, ListXml(["backups/aaa/", "backups/bbb/"], truncated: true))
            .Respond(200, ListXml(["backups/ccc/"]))
            .Respond(200, """{"name":"desk","connectionType":"windows","extra":1}""")
            .Respond(404, ErrorXml("NoSuchKey"))
            .Respond(200, """{"name":"mac","connectionType":"macos"}""");

        var repositories = await Client(http).ListRepositoriesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(
            [new S3Repository("aaa", "desk", "windows"), new S3Repository("bbb", null, null), new S3Repository("ccc", "mac", "macos")],
            repositories.OrderBy(repository => repository.Id, StringComparer.Ordinal));
        Assert.Equal("https://s3.example.com/bucket?delimiter=%2F&list-type=2&prefix=backups%2F", http.Requests[0].Url.AbsoluteUri);
        Assert.Equal("https://s3.example.com/bucket?delimiter=%2F&list-type=2&prefix=backups%2F&start-after=backups%2Fbbb0", http.Requests[1].Url.AbsoluteUri);
        Assert.Contains(http.Requests, request => request.Url.AbsoluteUri == "https://s3.example.com/bucket/backups/aaa/futo-backups.json");
        Assert.StartsWith("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261125/eu-central-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=", http.Requests[0].Headers["Authorization"]);
        Assert.Equal(S3Signer.EmptyPayloadHash, http.Requests[0].Headers["x-amz-content-sha256"]);
        Assert.Equal("20261125T120000Z", http.Requests[0].Headers["x-amz-date"]);
    }

    [Fact]
    public async Task ABucketRootIsListedWithAnEmptyPrefix()
    {
        var http = new FakeHttp().Respond(200, ListXml(["aaa/"])).Respond(404, ErrorXml("NoSuchKey"));

        var repositories = await Client(http, EngineFixture.S3Storage with { Prefix = string.Empty }).ListRepositoriesAsync(TestContext.Current.CancellationToken);

        Assert.Equal([new S3Repository("aaa", null, null)], repositories);
        Assert.Equal("https://s3.example.com/bucket?delimiter=%2F&list-type=2&prefix=", http.Requests[0].Url.AbsoluteUri);
        Assert.Equal("https://s3.example.com/bucket/aaa/futo-backups.json", http.Requests[1].Url.AbsoluteUri);
    }

    [Fact]
    public async Task WritingMetadataKeepsKeysItDoesNotKnow()
    {
        var http = new FakeHttp().Respond(200, """{"name":"old","custom":{"a":1}}""").Respond(200);

        await Client(http).WriteMetadataAsync("aaa", "test-pc", "windows", TestContext.Current.CancellationToken);

        var put = http.Requests[1];
        Assert.Equal(HttpMethod.Put, put.Method);
        Assert.Equal("https://s3.example.com/bucket/backups/aaa/futo-backups.json", put.Url.AbsoluteUri);
        var written = JsonElement.Parse(put.Body!);
        Assert.Equal("test-pc", written.GetProperty("name").GetString());
        Assert.Equal("windows", written.GetProperty("connectionType").GetString());
        Assert.Equal(1, written.GetProperty("custom").GetProperty("a").GetInt32());
        Assert.Equal(S3Signer.Hash(Encoding.UTF8.GetBytes(put.Body!)), put.Headers["x-amz-content-sha256"]);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("not json")]
    [InlineData("[1, 2]")]
    public void MergingIntoMissingOrUnreadableMetadataStartsFresh(string? existing) =>
        Assert.Equal("""{"name":"test-pc","connectionType":"windows"}""", S3Metadata.Merge(existing, "test-pc", "windows"));

    [Fact]
    public void ReadingMetadataIgnoresValuesThatAreNotText() => Assert.Equal((null, "macos"), S3Metadata.Read("""{"name":3,"connectionType":"macos"}"""));

    [Fact]
    public async Task DeletingARepositoryRemovesEveryObjectUnderItsFolder()
    {
        var http = new FakeHttp()
            .Respond(200, ListXml([], ["backups/aaa/config", "backups/aaa/data/00/x"], truncated: true))
            .Respond(200, ListXml([], ["backups/aaa/keys/k"]))
            .Respond(204)
            .Respond(204)
            .Respond(404, ErrorXml("NoSuchKey"));

        await Client(http).DeleteRepositoryAsync("aaa", TestContext.Current.CancellationToken);

        Assert.Equal("https://s3.example.com/bucket?list-type=2&prefix=backups%2Faaa%2F", http.Requests[0].Url.AbsoluteUri);
        Assert.Equal("https://s3.example.com/bucket?list-type=2&prefix=backups%2Faaa%2F&start-after=backups%2Faaa%2Fdata%2F00%2Fx", http.Requests[1].Url.AbsoluteUri);
        Assert.Equal(
            ["https://s3.example.com/bucket/backups/aaa/config", "https://s3.example.com/bucket/backups/aaa/data/00/x", "https://s3.example.com/bucket/backups/aaa/keys/k"],
            http.Requests.Where(request => request.Method == HttpMethod.Delete).Select(request => request.Url.AbsoluteUri).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task ListingThatStopsMovingForwardIsAnInvalidResponse()
    {
        var http = new FakeHttp().Respond(200, ListXml(["backups/aaa/"], truncated: true)).Respond(200, ListXml(["backups/aaa/"], truncated: true));

        var error = await Assert.ThrowsAsync<S3Exception>(() => Client(http).ListRepositoriesAsync(TestContext.Current.CancellationToken));

        Assert.Equal(S3Error.InvalidResponse, error.Error);
    }

    [Fact]
    public async Task ListingIgnoresWhatTheStorageReturnsOutsideTheFolder()
    {
        var http = new FakeHttp().Respond(200, ListXml(["backups/", "backups/aaa/", "backupsx/bbb/"], ["other/key"])).Respond(404, ErrorXml("NoSuchKey"));

        var repositories = await Client(http).ListRepositoriesAsync(TestContext.Current.CancellationToken);

        Assert.Equal([new S3Repository("aaa", null, null)], repositories);
    }

    [Theory]
    [InlineData("\r", false)]
    [InlineData("\r", true)]
    [InlineData("\r\n", false)]
    [InlineData("\t", false)]
    [InlineData("\n", true)]
    public async Task DeletingABackupInAFolderWithControlCharactersDeletesExactlyItsObjects(string separator, bool entitized)
    {
        var folder = "a" + separator + "b";
        string[] ours = [$"{folder}/aaa/config", $"{folder}/aaa/data/00/00aa"];
        string[] siblings = ["a\nb/aaa/config", "a\rb/aaa/keys/k", "a\r\nb/aaa/config", "a\tb/aaa/config", "a b/aaa/config"];
        var bucket = new FakeBucket(entitized, [.. ours, .. siblings.Where(key => !key.StartsWith(folder + "/", StringComparison.Ordinal))]);
        var client = new S3Client(EngineFixture.S3Storage with { Prefix = folder }, "secret", bucket.Client(), () => Now, pageSize: 1);

        Assert.Equal(["aaa"], (await client.ListRepositoriesAsync(TestContext.Current.CancellationToken)).Select(repository => repository.Id));
        await client.DeleteRepositoryAsync("aaa", TestContext.Current.CancellationToken);

        Assert.Equal(siblings.Where(key => !key.StartsWith(folder + "/", StringComparison.Ordinal)).Order(StringComparer.Ordinal), bucket.Keys);
    }

    [Fact]
    public async Task AnObjectTheStorageWouldNotDeleteIsReported()
    {
        var http = new FakeHttp().Respond(200, ListXml([], ["backups/aaa/config"])).Respond(409, ErrorXml("OperationAborted"));

        var error = await Assert.ThrowsAsync<S3Exception>(() => Client(http).DeleteRepositoryAsync("aaa", TestContext.Current.CancellationToken));

        Assert.Equal(S3Error.NotDeleted, error.Error);
        Assert.Equal("The storage did not delete backups/aaa/config (OperationAborted).", error.Message);
    }

    [Fact]
    public async Task CheckingListsOneKeyOfTheFolder()
    {
        var http = new FakeHttp().Respond(200, ListXml([]));

        await Client(http).CheckAsync(TestContext.Current.CancellationToken);

        Assert.Equal("https://s3.example.com/bucket?list-type=2&max-keys=1&prefix=backups%2F", http.Requests[0].Url.AbsoluteUri);
    }

    [Theory]
    [InlineData(403, "InvalidAccessKeyId", S3Error.AccessDenied)]
    [InlineData(403, "SignatureDoesNotMatch", S3Error.AccessDenied)]
    [InlineData(404, "NoSuchBucket", S3Error.BucketNotFound)]
    [InlineData(301, "PermanentRedirect", S3Error.WrongRegion)]
    [InlineData(400, "AuthorizationHeaderMalformed", S3Error.WrongRegion)]
    [InlineData(500, "InternalError", S3Error.Http)]
    public async Task CheckingExplainsWhatTheStorageRefused(int status, string code, S3Error expected)
    {
        var http = new FakeHttp().Respond(status, ErrorXml(code));

        var error = await Assert.ThrowsAsync<S3Exception>(() => Client(http).CheckAsync(TestContext.Current.CancellationToken));

        Assert.Equal(expected, error.Error);
    }

    [Fact]
    public void RefusalsReadLikeTheMacApp()
    {
        Assert.Equal(Text.S3AccessDenied, new S3Exception(S3Error.AccessDenied, 403).Message);
        Assert.Equal("The storage did not accept the access key. Check the access key ID and secret access key.", Text.S3AccessDenied);
        Assert.Equal("The bucket does not exist. Check the bucket name.", new S3Exception(S3Error.BucketNotFound, 404).Message);
        Assert.Equal("The storage returned an error (HTTP 503). Try again later.", new S3Exception(S3Error.Http, 503).Message);
        Assert.Equal("The storage returned an error (HTTP 400).", new S3Exception(S3Error.Http, 400).Message);
    }

    [Fact]
    public async Task AnUnreachableEndpointReadsAsAConnectionFailure()
    {
        var http = new FakeHttp().Throw(new HttpRequestException(HttpRequestError.ConnectionError, "refused"));

        var error = await Assert.ThrowsAsync<HttpRequestException>(() => Client(http).CheckAsync(TestContext.Current.CancellationToken));

        Assert.Equal(ConnectionFailure.Unreachable.Message("s3.example.com"), ErrorMessage.Text(error, EngineFixture.S3Storage.HostDisplayName));
    }

    [Fact]
    public async Task AMissingMetadataFileInAMissingBucketIsStillAnError()
    {
        var http = new FakeHttp().Respond(200, ListXml(["backups/aaa/"])).Respond((int)HttpStatusCode.NotFound, ErrorXml("NoSuchBucket"));

        var error = await Assert.ThrowsAsync<S3Exception>(() => Client(http).ListRepositoriesAsync(TestContext.Current.CancellationToken));

        Assert.Equal(S3Error.BucketNotFound, error.Error);
    }

    private sealed class FakeBucket(bool entitized, IEnumerable<string> keys) : HttpMessageHandler
    {
        private readonly SortedSet<string> objects = new(keys, StringComparer.Ordinal);
        private readonly Lock gate = new();

        public IReadOnlyList<string> Keys
        {
            get
            {
                lock (gate)
                {
                    return [.. objects];
                }
            }
        }

        public HttpClient Client() => new(this, disposeHandler: false);

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var key = Uri.UnescapeDataString(request.RequestUri!.AbsolutePath["/bucket".Length..].TrimStart('/'));
            lock (gate)
            {
                if (request.Method == HttpMethod.Delete)
                {
                    objects.Remove(key);
                    return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NoContent));
                }

                if (key.Length > 0) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound) { Content = new StringContent(ErrorXml("NoSuchKey")) });
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(List(Query(request.RequestUri))) });
            }
        }

        private static Dictionary<string, string> Query(Uri uri) => uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(pair => Uri.UnescapeDataString(pair[0]), pair => Uri.UnescapeDataString(pair.ElementAtOrDefault(1) ?? string.Empty), StringComparer.Ordinal);

        private string List(Dictionary<string, string> query)
        {
            var prefix = query.GetValueOrDefault("prefix", string.Empty);
            var delimiter = query.GetValueOrDefault("delimiter");
            var startAfter = query.GetValueOrDefault("start-after");
            var maxKeys = int.Parse(query.GetValueOrDefault("max-keys", "1000"), CultureInfo.InvariantCulture);
            var entries = new List<(string Value, bool IsPrefix)>();
            foreach (var key in objects.Where(key => key.StartsWith(prefix, StringComparison.Ordinal) && (startAfter is null || string.CompareOrdinal(key, startAfter) > 0)))
            {
                var cut = delimiter is null ? -1 : key.IndexOf(delimiter, prefix.Length, StringComparison.Ordinal);
                var entry = cut < 0 ? (key, false) : (key[..(cut + 1)], true);
                if (!entries.Contains(entry)) entries.Add(entry);
            }

            var page = entries.Take(maxKeys).ToList();
            var body = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListBucketResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">");
            body.Append(CultureInfo.InvariantCulture, $"<IsTruncated>{(entries.Count > page.Count ? "true" : "false")}</IsTruncated>");
            foreach (var (value, isPrefix) in page)
            {
                body.Append(isPrefix ? $"<CommonPrefixes><Prefix>{Text(value)}</Prefix></CommonPrefixes>" : $"<Contents><Key>{Text(value)}</Key><Size>1</Size></Contents>");
            }

            return body.Append("</ListBucketResult>").ToString();
        }

        private string Text(string value)
        {
            if (!entitized) return value.Replace("&", "&amp;", StringComparison.Ordinal).Replace("<", "&lt;", StringComparison.Ordinal);
            var text = new StringBuilder();
            using (var writer = XmlWriter.Create(text, new XmlWriterSettings { ConformanceLevel = ConformanceLevel.Fragment, NewLineHandling = NewLineHandling.Entitize }))
            {
                writer.WriteString(value);
            }

            return text.ToString();
        }
    }
}
