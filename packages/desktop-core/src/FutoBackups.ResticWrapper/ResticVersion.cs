using System.Globalization;
using System.Text.RegularExpressions;

namespace FutoBackups.ResticWrapper;

public sealed partial record ResticVersion(string Text, int? FutoRevision)
{
    public const int GracefulStopRevision = 5;

    private const string FutoMarker = "+futo.";

    public static readonly ResticVersion Unknown = new(string.Empty, null);

    public bool IsFuto => FutoRevision is not null;

    public bool StopsGracefully => FutoRevision >= GracefulStopRevision;

    public static ResticVersion Parse(string text) => new(text, FutoRevisionOf(text));

    private static int? FutoRevisionOf(string text)
    {
        if (!text.Contains(FutoMarker, StringComparison.Ordinal)) return null;
        var revision = FutoRevisionPattern().Match(text);
        return revision.Success ? int.Parse(revision.Groups[1].ValueSpan, CultureInfo.InvariantCulture) : 1;
    }

    [GeneratedRegex(@"\+futo\.(\d{1,6})(?=[.+]|$)")]
    private static partial Regex FutoRevisionPattern();
}
