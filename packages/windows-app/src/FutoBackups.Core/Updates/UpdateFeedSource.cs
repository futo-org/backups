using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;

using Velopack;
using Velopack.Logging;
using Velopack.Sources;

namespace FutoBackups.Core.Updates;

public sealed class UpdateFeedException(string message) : Exception(message);

public sealed class UpdateFeedSource(HttpClient http, Uri feedRoot, Uri releasesRoot, string? publicKeyPem, TimeSpan? downloadIdleTimeout = null) : IUpdateSource
{
    private readonly TimeSpan idleTimeout = downloadIdleTimeout ?? TimeSpan.FromMinutes(1);

    public static bool IsSignedBy(byte[] feed, string base64Signature, string publicKeyPem)
    {
        using var key = ECDsa.Create();
        try
        {
            key.ImportFromPem(publicKeyPem);
            return key.VerifyData(feed, Convert.FromBase64String(base64Signature), HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
        }
        catch (Exception error) when (error is ArgumentException or FormatException or CryptographicException)
        {
            return false;
        }
    }

    public async Task<VelopackAssetFeed> GetReleaseFeed(IVelopackLogger logger, string? appId, string channel, Guid? stagingId = null, VelopackAsset? latestLocalRelease = null)
    {
        var name = $"releases.{channel}.json";
        var feed = await DownloadAsync(new Uri(feedRoot, name), CancellationToken.None);
        if (publicKeyPem is not null)
        {
            var signature = await DownloadAsync(new Uri(feedRoot, name + ".sig"), CancellationToken.None);
            if (!IsSignedBy(feed, Encoding.ASCII.GetString(signature).Trim(), publicKeyPem))
            {
                throw new UpdateFeedException($"{name} is not signed by the FUTO Backups release key");
            }
        }

        return VelopackAssetFeed.FromJson(Encoding.UTF8.GetString(feed));
    }

    public async Task DownloadReleaseEntry(IVelopackLogger logger, VelopackAsset releaseEntry, string localFile, Action<int> progress, CancellationToken cancelToken = default)
    {
        var url = new Uri(releasesRoot, $"windows-v{releaseEntry.Version}/{Uri.EscapeDataString(releaseEntry.FileName)}");
        using var download = CancellationTokenSource.CreateLinkedTokenSource(cancelToken);
        download.CancelAfter(idleTimeout);
        try
        {
            using var response = await GetAsync(url, HttpCompletionOption.ResponseHeadersRead, download.Token);
            var length = response.Content.Headers.ContentLength;
            await using var body = await response.Content.ReadAsStreamAsync(download.Token);
            await using var file = File.Create(localFile, 81920, FileOptions.Asynchronous);
            var buffer = new byte[81920];
            long written = 0;
            var reported = 0;
            while (true)
            {
                download.CancelAfter(idleTimeout);
                var read = await body.ReadAsync(buffer, download.Token);
                if (read == 0)
                {
                    break;
                }

                await file.WriteAsync(buffer.AsMemory(0, read), download.Token);
                written += read;
                if (length is > 0)
                {
                    var percent = (int)Math.Min(100, written * 100 / length.Value);
                    if (percent > reported)
                    {
                        reported = percent;
                        progress(percent);
                    }
                }
            }

            if (reported < 100)
            {
                progress(100);
            }
        }
        catch (OperationCanceledException) when (!cancelToken.IsCancellationRequested)
        {
            throw new UpdateFeedException($"{url} sent no data for {idleTimeout.TotalSeconds.ToString(CultureInfo.InvariantCulture)} seconds");
        }
    }

    private async Task<byte[]> DownloadAsync(Uri url, CancellationToken cancellation)
    {
        using var response = await GetAsync(url, HttpCompletionOption.ResponseContentRead, cancellation);
        return await response.Content.ReadAsByteArrayAsync(cancellation);
    }

    private async Task<HttpResponseMessage> GetAsync(Uri url, HttpCompletionOption completion, CancellationToken cancellation)
    {
        var response = await http.GetAsync(url, completion, cancellation);
        if (response.StatusCode != HttpStatusCode.OK)
        {
            response.Dispose();
            throw new UpdateFeedException($"{url} returned HTTP {(int)response.StatusCode}");
        }

        return response;
    }
}
