using System.Text.RegularExpressions;

using FutoBackups.Core.Support;

namespace FutoBackups.Linux.Platform;

public static partial class DiagnosticText
{
    internal static string HelperLine(string text, PathRedactor? redactor) =>
        redactor is null || HelperStatus().IsMatch(text) ? SafeLine(text) : redactor.OpaquePlaceholder(text);

    [GeneratedRegex(@"\A(?:exiting after idle timeout|backup could not start|probe completed for [0-9]+ folders?|" +
        @"serving org\.futo\.Backups\.Helper1, version [0-9.]+, protocol [0-9]+|" +
        @"backup [a-f0-9]{16} (?:exited with code -?[0-9]+|for uid [0-9]+ started as /org/futo/Backups/Helper1/Job/[0-9]+ \(restic pid [0-9]+\)))\z")]
    private static partial Regex HelperStatus();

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
