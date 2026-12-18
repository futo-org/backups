using FutoBackups.Core.State;

namespace FutoBackups.Core.S3;

public static class S3Http
{
    private static readonly Lazy<HttpClient> UnverifiedClient = new(() => new HttpClient(new SocketsHttpHandler
    {
        SslOptions = { RemoteCertificateValidationCallback = static (_, _, _, _) => true },
    })
    { Timeout = TimeSpan.FromSeconds(30) });

    public static HttpClient Unverified => UnverifiedClient.Value;

    public static HttpClient For(S3Storage storage, HttpClient verified) => storage.InsecureTls ? Unverified : verified;
}
