using System.Globalization;
using System.Net;
using System.Text;

using FutoBackups.Core.Updates;
using FutoBackups.UpdateSigning;

using Velopack;
using Velopack.Logging;

namespace FutoBackups.Core.Tests.Updates;

public class UpdateFeedSourceTests
{
    private const string Feed = """{"Assets":[{"PackageId":"FUTOBackups","Version":"1.26.0","Type":"Full","FileName":"FUTOBackups-1.26.0-win-x64-full.nupkg","SHA1":"a","SHA256":"b","Size":3}]}""";

    private static readonly Uri FeedRoot = new("https://github.com/futo-org/backups/releases/download/windows-feed/");

    private static readonly Uri ReleasesRoot = new("https://github.com/futo-org/backups/releases/download/");

    private static readonly UpdateKeyPair ReleaseKey = UpdateSignature.Generate();

    private static string Sign(string feed, UpdateKeyPair key) => UpdateSignature.Sign(Encoding.UTF8.GetBytes(feed), key.PrivateKey);

    private static UpdateFeedSource Source(FakeHttp transport) =>
        new(transport.Client(), FeedRoot, ReleasesRoot, ReleaseKey.PublicKey);

    [Fact]
    public async Task AFeedSignedByTheReleaseKeyListsItsReleases()
    {
        var transport = new FakeHttp().Respond(200, Feed).Respond(200, Sign(Feed, ReleaseKey) + "\n");

        var feed = await Source(transport).GetReleaseFeed(NullVelopackLogger.Instance, "FUTOBackups", "win-x64");

        Assert.Equal("1.26.0", Assert.Single(feed.Assets).Version.ToString());
        Assert.Equal(
            [new Uri(FeedRoot, "releases.win-x64.json"), new Uri(FeedRoot, "releases.win-x64.json.sig")],
            transport.Requests.Select(request => request.Url));
    }

    [Fact]
    public async Task AFeedSignedByTheReleaseScriptVerifies()
    {
        const string publicKey = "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";
        const string signature = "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";
        var transport = new FakeHttp().Respond(200, Feed).Respond(200, signature + "\n");

        var feed = await new UpdateFeedSource(transport.Client(), FeedRoot, ReleasesRoot, publicKey).GetReleaseFeed(NullVelopackLogger.Instance, "FUTOBackups", "win-x64");

        Assert.Equal("1.26.0", Assert.Single(feed.Assets).Version.ToString());
    }

    [Fact]
    public async Task AFeedSignedByAnyOtherKeyIsRefused()
    {
        var transport = new FakeHttp().Respond(200, Feed).Respond(200, Sign(Feed, UpdateSignature.Generate()));

        await Assert.ThrowsAsync<UpdateFeedException>(() => Source(transport).GetReleaseFeed(NullVelopackLogger.Instance, "FUTOBackups", "win-x64"));
    }

    [Fact]
    public async Task AFeedChangedAfterSigningIsRefused()
    {
        var transport = new FakeHttp().Respond(200, Feed.Replace("1.26.0", "9.9.9")).Respond(200, Sign(Feed, ReleaseKey));

        await Assert.ThrowsAsync<UpdateFeedException>(() => Source(transport).GetReleaseFeed(NullVelopackLogger.Instance, "FUTOBackups", "win-x64"));
    }

    [Fact]
    public async Task AMissingSignatureIsRefused()
    {
        var transport = new FakeHttp().Respond(200, Feed).Respond(404, "Not Found");

        await Assert.ThrowsAsync<UpdateFeedException>(() => Source(transport).GetReleaseFeed(NullVelopackLogger.Instance, "FUTOBackups", "win-x64"));
    }

    [Fact]
    public async Task WithoutAReleaseKeyTheFeedIsReadWithoutASignature()
    {
        var transport = new FakeHttp().Respond(200, Feed);

        var feed = await new UpdateFeedSource(transport.Client(), FeedRoot, ReleasesRoot, null).GetReleaseFeed(NullVelopackLogger.Instance, "FUTOBackups", "win-x64");

        Assert.Equal("1.26.0", Assert.Single(feed.Assets).Version.ToString());
        Assert.Equal([new Uri(FeedRoot, "releases.win-x64.json")], transport.Requests.Select(request => request.Url));
    }

    [Fact]
    public async Task APackageIsDownloadedFromTheReleaseOfItsVersion()
    {
        var transport = new FakeHttp().Respond(200, "pkg");
        var asset = VelopackAssetFeed.FromJson(Feed).Assets.Single();
        var file = Path.GetTempFileName();

        await Source(transport).DownloadReleaseEntry(NullVelopackLogger.Instance, asset, file, _ => { }, TestContext.Current.CancellationToken);

        Assert.Equal(new Uri(ReleasesRoot, "windows-v1.26.0/FUTOBackups-1.26.0-win-x64-full.nupkg"), Assert.Single(transport.Requests).Url);
        Assert.Equal("pkg", await File.ReadAllTextAsync(file, TestContext.Current.CancellationToken));
        File.Delete(file);
    }

    [Fact]
    public async Task ALargePackageLandsOnDiskIntactWhileProgressClimbsTo100()
    {
        var package = string.Concat(Enumerable.Range(0, 50_000).Select(index => index.ToString("D6", CultureInfo.InvariantCulture)));
        var transport = new FakeHttp().Respond(200, package);
        var asset = VelopackAssetFeed.FromJson(Feed).Assets.Single();
        var file = Path.GetTempFileName();
        var reports = new List<int>();

        await Source(transport).DownloadReleaseEntry(NullVelopackLogger.Instance, asset, file, reports.Add, TestContext.Current.CancellationToken);

        Assert.Equal(package, await File.ReadAllTextAsync(file, TestContext.Current.CancellationToken));
        Assert.True(reports.Count > 1);
        Assert.Equal(reports.Order(), reports);
        Assert.Equal(100, reports[^1]);
        File.Delete(file);
    }

    [Fact]
    public async Task AMissingPackageIsRefused()
    {
        var transport = new FakeHttp().Respond(404, "Not Found");
        var asset = VelopackAssetFeed.FromJson(Feed).Assets.Single();
        var file = Path.GetTempFileName();

        await Assert.ThrowsAsync<UpdateFeedException>(() => Source(transport).DownloadReleaseEntry(NullVelopackLogger.Instance, asset, file, _ => { }, TestContext.Current.CancellationToken));
        File.Delete(file);
    }

    [Fact(Timeout = 10_000)]
    public async Task APackageWhoseBodyStallsFailsInsteadOfWaitingForever()
    {
        using var transport = new StalledBodyHttp();
        using var http = new HttpClient(transport, disposeHandler: false);
        var source = new UpdateFeedSource(http, FeedRoot, ReleasesRoot, null, TimeSpan.FromMilliseconds(50));
        var asset = VelopackAssetFeed.FromJson(Feed).Assets.Single();
        var file = Path.GetTempFileName();

        await Assert.ThrowsAsync<UpdateFeedException>(() => source.DownloadReleaseEntry(NullVelopackLogger.Instance, asset, file, _ => { }, TestContext.Current.CancellationToken));
        File.Delete(file);
    }

    private sealed class StalledBodyHttp : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StreamContent(new StalledStream()) });
    }

    private sealed class StalledStream : MemoryStream
    {
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
            return 0;
        }
    }
}
