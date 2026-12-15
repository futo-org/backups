using System.Net;
using System.Runtime.InteropServices;

namespace FutoBackups.Linux.Platform;

public sealed class UpdateFeedException(string message) : Exception(message);

public static class UpdateFeed
{
    public const string Package = "futo-backups";
    public const string MockFileName = "Packages";

    public static readonly Uri Repository = new("https://packages.futo.cloud/apt/");

    public static Uri For(Architecture architecture) =>
        new(Repository, $"dists/stable/main/binary-{(architecture == Architecture.Arm64 ? "arm64" : "amd64")}/Packages");

    public static Uri? Configured(bool mock, string mockFolder)
    {
        if (mock) return new Uri(Path.Combine(mockFolder, MockFileName));
#if DEBUG
        return null;
#else
        return For(RuntimeInformation.ProcessArchitecture);
#endif
    }

    public static Func<CancellationToken, Task<PackageVersion>> Reader(HttpClient http, Uri feed) =>
        async cancellation => NewestVersion(await ReadAsync(http, feed, cancellation), feed);

    public static PackageVersion NewestVersion(string index, Uri feed)
    {
        PackageVersion? newest = null;
        foreach (var stanza in index.ReplaceLineEndings("\n").Split("\n\n", StringSplitOptions.RemoveEmptyEntries))
        {
            var fields = Fields(stanza);
            if (fields.GetValueOrDefault("Package") != Package || fields.GetValueOrDefault("Version") is not { Length: > 0 } listed) continue;
            if (!PackageVersion.TryParsePackage(listed, out var version)) throw new UpdateFeedException($"{feed} lists {Package} {listed}, which is not a version");
            if (newest is not { } found || version > found)
            {
                newest = version;
            }
        }

        return newest ?? throw new UpdateFeedException($"{feed} does not list {Package}");
    }

    private static async Task<string> ReadAsync(HttpClient http, Uri feed, CancellationToken cancellation)
    {
        if (feed.IsFile) return await File.ReadAllTextAsync(feed.LocalPath, cancellation);
        using var response = await http.GetAsync(feed, HttpCompletionOption.ResponseContentRead, cancellation);
        if (response.StatusCode != HttpStatusCode.OK) throw new UpdateFeedException($"{feed} returned HTTP {(int)response.StatusCode}");
        return await response.Content.ReadAsStringAsync(cancellation);
    }

    private static Dictionary<string, string> Fields(string stanza)
    {
        var fields = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in stanza.Split('\n'))
        {
            if (line.Length == 0 || char.IsWhiteSpace(line[0])) continue;
            var colon = line.IndexOf(':', StringComparison.Ordinal);
            if (colon > 0)
            {
                fields.TryAdd(line[..colon], line[(colon + 1)..].Trim());
            }
        }

        return fields;
    }
}
