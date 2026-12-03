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
        const string publicKey = "bK2Dd6L5h3jUEHQdeZqN36wzfYm1DdcLm/SrinL6ICCiUIR0t4eBwlDPZr9EqKW8xm8KZAb6jpc6gMFbukf+YQXQowfjWTfpVBPk235NnvjxXQPHJRbMmfwhaCvOQIhZUOw8OxqWKfMzeOt+jQPIcZXbQC4dl1g88zmtncWgFu64fyxP3Wy2I8rkPukj4+8R07PtqAdEfSen+8o9Cq37XLAaTq20UwLa7tIQANou46T67ZkvSCehMFufCEuBemhPqkBGDSQrbDno8cygUMNgUsXqISb8l9RRUxADXwl3Nd9QAMxhPRKCz5dsjiUkPKGqPB1zGSSByd7CtVSXW040a8rKSUm+eU27F3sWFbHJcNuBnK+AGVlZ5/XQqavXA69TmoWfH0+GamsY9558sg9yth5rt4czYHf47xyRPaIIbj6OD7PmzY05e69Wh5ZR+Lsee/189z6msdnuK5FEkA90Q/BEpVGOaumU0XD+NHTbOR8hLZosuOELUdW9zYxhdN4+2VBffIziKOeiht4fhMbYlLMHKw5xZCKmWm0VbxNTcPz3X+GktyVMKO7H5TrcaAyvElkuQCNNph0Hz6mttUYj72T81b8aKcjlq7X0fnJ4PSBRzzuO1BvU2LhVWv036stJwLaH9q8iQw+Ayoeg1g/OlHvDar0jEn4L2qOTvQG9mmQrC8wynfIaDwIPGg+2NeygM9lRX/dBPraP3tDdW1BCYvc6mm4mNDyVUqntBiy9Mi3ELGkd/KFUInQrLBKNYScyLe685XqEfhTt/blgZ4mgiK9d85d4gKEubgtyxQRngUt1r5nQNQhon7t6oVjTp1mTcUas/Hh5M5ReaJVw9vmvoXtiN4aTgNLGwCssMfc3fRu9h8NyK1+3yCKN5f1fH0Jg/jGoPf3/1F7oGJ2AuaTtjBWaak/fBo6fJjkWgtWFjZ7eqwtTFX9yfyZ0cFLqkbGdqRAg5IkTkw8j1twTv1mtAednoL4mg+588amypxp+UTAZO1P1I/MpWAfir9v4pPQxrZoOofqAiWpOz7JvTuqv+zhfGek/+SCGMl7Ct+GRDZyo06FyUSoFgEdTYoyCQfgWuJ4/MRwcL4nomi9TcoE0FyXKUCiGGT/H/yk5VEs2JYcjg2Xe8ZimFJjV96m2MiWlzBtHcKB0PrxJhsN0BupM4dfI8vJYCDxiYOe8BCoH1RTj62ChNBgHCB6Twp8PwLurFiCtBumkCRaSazYrFDGEfYd5whjf3FSgnNWZ64ZdAtaSQQMYYy0ooLr3vrfUff2KP/KRoET8p4/ckOaJMqzQWvZGZcxZOdoPchMWdiERfrceo2ItbuNTLBWsblq5LseZzJocE2SbUVJp+ccaGbhSzfPVy1knoDqMl5mnvPRqFuGPN6j+ZC5mCVF9lPqYX0viWDEySRnlQNPyYWx0sDLIZqCZvZdzttJzS7euNut1pvXMBHTSuZuJVGTAD/bHOSeYj5yOh9YljG9TwIlXeI4QNV6yWmDcZStz69NeRJIUOHHD7OcfYADG5IAW5CqlN3WsgeOSZZWjgA6oFc77+tEPNZYyT2I8S20QtKIExmTWv6PS5qKC408rtHRHoRYMHbaB6bCSP9DO7Dsukomh1uuuXaodKQq0OBeme3alY+qKtVwtmmcYGqJ30Bs7stQnao94rSKJ+5HQAr3cQ4qU6KTEXZ0jrBGZNmXkQdld2zAJr9uVwEwn6412dYN1r4nxS6i+RBDYzhHrO4Jpxqt3IPjB8meozRFuxonEIRMnGt8oPleyj09GKuPSZhekFLGeQ3iUnym/+AfeXp5uF6gGuIMRN3Ol1VOEsaYydK8Zn9bPoiifap3XdonAMsDUz0OWpl8QWtev90a8A3XXqJPZ97BAiQ2kqeLT1jtLTze3I+Kk3MpbCdtir5jjSqmTfjGMUbowbz8ALQ2QnlYvnQ61s8GDXDPbhw+iNGtrcYYJxgy7+CMNJ8+2hk7/J7pF9p9x0WMQYRKItWfzWTSamIwweRblTmpGNfvgsWxjEeZdi38hesXn+dvK6BmLedVl1yMZCQN1enD5cIV5U47fY6bviFVv8Y152hjanLIWHlGenrMke+55I8dcP32W2pL+6ouoI63ETMxvNAEX90uCQ/V3ze4T/7Zcj+WlcSjsI7OcIiaPcCTCCPBCAHekt3qndOdpUxrsGxyOqau6cB7WYZgG6emNHypq/xvqQbZ3MaDLQKQjH4CBsdNFdDrrUIiPQ9g/CF55K5qpFaFEv7DJHTRno99aGa6VfJyQi+TgB5532bUwtY3aZbYsB9jdF8AeYARlCjEpb2ATU6kNb3+OZgBrIFFtnNlANuXPv9KIC+ktJYMRmCEllbStJTTKmtDMNH7n1vHjPE97zvZbjn6CQBb+LM/WvITFtXLF6IiQlyHzREI66cOVinq1Z+UdAG4M6j3iYkU0vpNqnbm1F4xvYHD9cHjghax269bxCFdpIcx7i6YeYEXfKHJ1zgnck4FiQGI1DX0pR+TsNe/FcMdfe04qgBE/jY2gMLjQGq+YipVH5IxT3DxOcumnLP8nJAO8UI+Y1vSyvSVzYKgnl3LgkH+TVPdBMjafdD2ale0SsXvQxTdywrIEx7tbLnanz7Y3yt5ia+90Q4cJFr4kyYJjJ3cFx2NK33eLwsWRFzTW5xy8s+Lx0DPpZxecZfNzDRMF7oGlJqTLeg==";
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
