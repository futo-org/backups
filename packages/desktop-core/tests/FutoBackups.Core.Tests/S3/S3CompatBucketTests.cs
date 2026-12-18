using System.Net;
using System.Text;

namespace FutoBackups.Core.Tests.S3;

public class S3CompatBucketTests
{
    private static readonly S3CompatTarget Target = new("paged", "http://s3.example.com", null, "AKID", "secret");

    private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

    [Fact]
    public async Task ListingReadsEveryPage()
    {
        var server = new PagedBucket(Enumerable.Range(0, 7).Select(index => $"data/{index}"), pageSize: 2);
        using var http = new HttpClient(server);
        var bucket = new S3CompatBucket(Target, "bucket", http);

        var keys = await bucket.KeysAsync("data/", Cancellation);

        Assert.Equal(Enumerable.Range(0, 7).Select(index => $"data/{index}"), keys);
        Assert.Equal(4, server.Listings);
    }

    [Fact]
    public async Task ATruncatedPageThatDoesNotMoveOnFails()
    {
        var server = new PagedBucket(["data/0", "data/1", "data/2"], pageSize: 2) { Stuck = true };
        using var http = new HttpClient(server);
        var bucket = new S3CompatBucket(Target, "bucket", http);

        await Assert.ThrowsAsync<InvalidOperationException>(() => bucket.KeysAsync("data/", Cancellation));
        Assert.Equal(2, server.Listings);
    }

    [Fact]
    public async Task CleaningUpDeletesObjectsOnEveryPageBeforeTheBucket()
    {
        var server = new PagedBucket(Enumerable.Range(0, 5).Select(index => $"data/{index}"), pageSize: 2);
        using var http = new HttpClient(server);

        await new S3CompatBucket(Target, "bucket", http).DisposeAsync();

        Assert.Empty(server.Objects);
        Assert.True(server.BucketDeleted);
    }

    [Fact]
    public async Task CleaningUpFailsWhenObjectsAreLeft()
    {
        var server = new PagedBucket(["data/0", "data/1"], pageSize: 2) { KeepsObjects = true };
        using var http = new HttpClient(server);

        await Assert.ThrowsAsync<InvalidOperationException>(async () => await new S3CompatBucket(Target, "bucket", http).DisposeAsync());
        Assert.False(server.BucketDeleted);
    }

    private sealed class PagedBucket(IEnumerable<string> keys, int pageSize) : HttpMessageHandler
    {
        private readonly SortedSet<string> objects = new(keys, StringComparer.Ordinal);

        public IReadOnlyCollection<string> Objects => objects;

        public int Listings { get; private set; }

        public bool Stuck { get; init; }

        public bool KeepsObjects { get; init; }

        public bool BucketDeleted { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var key = Uri.UnescapeDataString(request.RequestUri!.AbsolutePath["/bucket".Length..].TrimStart('/'));
            if (request.Method == HttpMethod.Delete)
            {
                if (key.Length == 0)
                {
                    BucketDeleted = true;
                }
                else if (!KeepsObjects)
                {
                    objects.Remove(key);
                }

                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NoContent));
            }

            Listings++;
            var query = request.RequestUri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries)
                .Select(pair => pair.Split('=', 2))
                .ToDictionary(pair => Uri.UnescapeDataString(pair[0]), pair => Uri.UnescapeDataString(pair.ElementAtOrDefault(1) ?? string.Empty), StringComparer.Ordinal);
            var startAfter = Stuck ? null : query.GetValueOrDefault("start-after");
            var prefix = query.GetValueOrDefault("prefix", string.Empty);
            var matching = objects.Where(listed => listed.StartsWith(prefix, StringComparison.Ordinal) && (startAfter is null || string.CompareOrdinal(listed, startAfter) > 0)).ToList();
            var page = matching.Take(pageSize).ToList();
            var body = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><ListBucketResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">");
            body.Append(matching.Count > page.Count ? "<IsTruncated>true</IsTruncated>" : "<IsTruncated>false</IsTruncated>");
            foreach (var listed in page)
            {
                body.Append("<Contents><Key>").Append(listed).Append("</Key><Size>1</Size></Contents>");
            }

            body.Append("</ListBucketResult>");
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body.ToString()) });
        }
    }
}
