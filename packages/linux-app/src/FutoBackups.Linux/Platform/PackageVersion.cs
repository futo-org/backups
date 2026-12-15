using System.Globalization;

namespace FutoBackups.Linux.Platform;

public readonly record struct PackageVersion(int Epoch, Version Release, string? Prerelease) : IComparable<PackageVersion>
{
    public string Upstream => Prerelease is null ? Release.ToString() : $"{Release}-{Prerelease}";

    public static bool operator <(PackageVersion left, PackageVersion right) => left.CompareTo(right) < 0;

    public static bool operator >(PackageVersion left, PackageVersion right) => left.CompareTo(right) > 0;

    public static bool operator <=(PackageVersion left, PackageVersion right) => left.CompareTo(right) <= 0;

    public static bool operator >=(PackageVersion left, PackageVersion right) => left.CompareTo(right) >= 0;

    public static bool TryParsePackage(string text, out PackageVersion version)
    {
        var upstream = text.Trim();
        var epoch = 0;
        var colon = upstream.IndexOf(':', StringComparison.Ordinal);
        if (colon >= 0)
        {
            if (!int.TryParse(upstream[..colon], NumberStyles.None, CultureInfo.InvariantCulture, out epoch))
            {
                version = default;
                return false;
            }

            upstream = upstream[(colon + 1)..];
        }

        var revision = upstream.LastIndexOf('-');
        if (revision >= 0)
        {
            upstream = upstream[..revision];
        }

        return TryParse(epoch, upstream, '~', out version);
    }

    public static bool TryParseApp(string text, out PackageVersion version) => TryParse(0, text.Trim().Split('+')[0], '-', out version);

    public int CompareTo(PackageVersion other)
    {
        if (Epoch != other.Epoch) return Epoch.CompareTo(other.Epoch);
        var release = Release.CompareTo(other.Release);
        if (release != 0) return release;
        if (Prerelease is null || other.Prerelease is null) return (Prerelease is null).CompareTo(other.Prerelease is null);
        return ComparePrerelease(Prerelease, other.Prerelease);
    }

    private static bool TryParse(int epoch, string text, char prereleaseMark, out PackageVersion version)
    {
        version = default;
        var mark = text.IndexOf(prereleaseMark, StringComparison.Ordinal);
        var release = mark < 0 ? text : text[..mark];
        var prerelease = mark < 0 ? null : text[(mark + 1)..];
        var parts = release.Split('.');
        if (parts.Length is < 1 or > 4 || prerelease is { Length: 0 }) return false;
        var numbers = new int[4];
        for (var index = 0; index < parts.Length; index++)
        {
            if (!int.TryParse(parts[index], NumberStyles.None, CultureInfo.InvariantCulture, out numbers[index])) return false;
        }

        version = new PackageVersion(epoch, parts.Length > 3 ? new Version(numbers[0], numbers[1], numbers[2], numbers[3]) : new Version(numbers[0], numbers[1], numbers[2]), prerelease);
        return true;
    }

    private static int ComparePrerelease(string left, string right)
    {
        var lefts = left.Split('.');
        var rights = right.Split('.');
        for (var index = 0; index < Math.Min(lefts.Length, rights.Length); index++)
        {
            var leftNumeric = int.TryParse(lefts[index], NumberStyles.None, CultureInfo.InvariantCulture, out var leftNumber);
            var rightNumeric = int.TryParse(rights[index], NumberStyles.None, CultureInfo.InvariantCulture, out var rightNumber);
            var compared = (leftNumeric, rightNumeric) switch
            {
                (true, true) => leftNumber.CompareTo(rightNumber),
                (true, false) => -1,
                (false, true) => 1,
                _ => string.CompareOrdinal(lefts[index], rights[index]),
            };
            if (compared != 0) return compared;
        }

        return lefts.Length.CompareTo(rights.Length);
    }
}
