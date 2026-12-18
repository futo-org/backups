using System.Text.RegularExpressions;

namespace FutoBackups.Linux.Platform;

public static partial class DiagnosticText
{
    public static string SafeLine(string text)
    {
        if (text.Length > 4096) return "<long text omitted>";
        text = UrlUserInfo().Replace(text, "$1");
        if (SensitiveAssignment().IsMatch(text)) return "<credential-bearing text omitted>";
        var safe = Credentials().Replace(Url().Replace(text, "<URL omitted>"), "<credential omitted>");
        safe = HexKey().Replace(safe, "<key omitted>");
        return string.Concat(safe.Select(character => char.IsControl(character) ? ' ' : character)).Trim();
    }

    [GeneratedRegex("""(?ix)\b(?:\w*(?:password|passwd|credentials?|secrets?|tokens?|api[_ -]?keys?|access[_ -]?keys?|recovery[_ -]?keys?|master[_ -]?keys?|private[_ -]?keys?)\w*|authorization|cookie|username|user|env(?:ironment)?)\b\s*["']?\s*[:=]|\b(?:bearer|basic)\s+[a-z0-9+/_.=-]+|\b(?-i:[A-Z][A-Z0-9_]*)\s*=""")]
    private static partial Regex SensitiveAssignment();

    [GeneratedRegex(@"\b([a-z][a-z0-9+.-]*://|(?:rest|s3|sftp|rclone|azure|gs|b2|swift):)[^\s/?#]*@", RegexOptions.IgnoreCase)]
    private static partial Regex UrlUserInfo();

    [GeneratedRegex(@"\b(?:[a-z][a-z0-9+.-]*://|(?:rest|s3|sftp|rclone|azure|gs|b2|swift):)\S+", RegexOptions.IgnoreCase)]
    private static partial Regex Url();

    [GeneratedRegex(@"(?:[^\s/@:]+:[^\s/@]+@|[^\s/@]+@(?=(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\]):))|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")]
    private static partial Regex Credentials();

    [GeneratedRegex(@"(?i)\b(?:[a-f0-9][\s-]?){63}[a-f0-9]\b")]
    private static partial Regex HexKey();
}
