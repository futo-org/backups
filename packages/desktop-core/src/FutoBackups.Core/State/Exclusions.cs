using System.Text.RegularExpressions;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.State;

public enum ExclusionError
{
    Empty,
    AlreadyExcluded,
}

public sealed class ExclusionException(ExclusionError error)
    : PlainMessageException(error == ExclusionError.Empty ? Text.ErrorEnterFolderFilePattern : Text.ErrorAlreadyExcluded)
{
    public ExclusionError Error { get; } = error;
}

public static partial class Exclusions
{
    public static string[] Defaults(string home, DesktopPlatform platform) =>
        platform.DefaultExcludesByVersion.SelectMany(version => version).Select(pattern => ExpandHome(pattern, home, platform.PathStyle)).ToArray();

    public static bool IsDefault(string pattern, string home, DesktopPlatform platform) => Defaults(home, platform).Contains(pattern, platform.PathStyle.Comparer);

    public static string PatternForPath(string path, PathStyle style) =>
        style.HasDriveLetters ? path.Replace("[", "[[]") : string.Concat(path.Select(character => character is '[' or '*' or '?' or '\\' ? UnixLiteral(character) : character.ToString()));

    public static string? NormalizedPattern(string input, string home, PathStyle style)
    {
        var trimmed = input.Trim();
        if (trimmed.Length == 0) return null;
        var expanded = ExpandHome(trimmed, home, style);
        if (expanded.Length <= 1 || !style.IsSeparator(expanded[^1]) || (style.HasDriveLetters && expanded.EndsWith(":\\", StringComparison.Ordinal))) return expanded;
        return expanded[..^1];
    }

    public static List<string> Adding(IReadOnlyList<string> patterns, IReadOnlyList<string> excludes, PathStyle style)
    {
        var fresh = patterns.Where(pattern => !excludes.Contains(pattern, style.Comparer)).ToList();
        if (fresh.Count == 0) throw new ExclusionException(patterns.Count == 0 ? ExclusionError.Empty : ExclusionError.AlreadyExcluded);
        var result = excludes.ToList();
        foreach (var pattern in fresh.Where(pattern => !result.Contains(pattern, style.Comparer)))
        {
            result.Add(pattern);
        }

        return result;
    }

    public static bool IsExcluded(string path, IReadOnlyList<string> excludes, PathStyle style) => excludes.Aggregate(false, (excluded, exclude) =>
        exclude.StartsWith('!')
            ? excluded && ExcludePattern.Parse(exclude[1..], style)?.Matches(path) != true
            : excluded || ExcludePattern.Parse(exclude, style)?.Matches(path) == true);

    internal static bool ExcludesFolderContents(string folder, IReadOnlyList<string> excludes, PathStyle style)
    {
        if (IsExcluded(folder, excludes, style)) return true;
        for (var index = excludes.Count - 1; index >= 0; index--)
        {
            var pattern = excludes[index];
            if (pattern.StartsWith('!'))
            {
                if (ExcludePattern.Parse(pattern[1..], style)?.MayMatchChildOf(folder) == true) return false;
            }
            else if (ExcludePattern.Parse(pattern, style)?.MatchesEverythingIn(folder) == true)
            {
                return true;
            }
        }

        return false;
    }

    public static List<string> Excluding(IReadOnlyList<string> paths, IReadOnlyList<string> excludes, PathStyle style)
    {
        var result = excludes.ToList();
        foreach (var path in paths.Where(path => !IsExcluded(path, result, style)))
        {
            var literal = PatternForPath(path, style);
            result.RemoveAll(pattern => style.PathEquals(pattern, literal));
            result.Add(literal);
        }

        return result;
    }

    public static List<string> EndingWith(IEnumerable<string> paths, IReadOnlyList<string> excludes, PathStyle style)
    {
        var always = paths.Select(path => PatternForPath(path, style)).Distinct(style.Comparer).ToList();
        return [.. excludes.Where(pattern => !always.Contains(pattern, style.Comparer)), .. always];
    }

    public static bool CoversAnyFolder(string pattern, IReadOnlyList<string> folders, PathStyle style) =>
        ExcludePattern.Parse(pattern, style) is { } exclusion && folders.Any(exclusion.MatchesEverythingIn);

    public static bool WouldExcludeAnyFolder(string path, IReadOnlyList<string> folders, PathStyle style) => CoversAnyFolder(PatternForPath(path, style), folders, style);

    public static IEnumerable<string> RestorableDefaults(IReadOnlyList<string> folders, string home, DesktopPlatform platform) =>
        Defaults(home, platform).Where(pattern => !CoversAnyFolder(pattern, folders, platform.PathStyle));

    public static List<string> RestoringDefaults(IReadOnlyList<string> excludes, IReadOnlyList<string> folders, string home, DesktopPlatform platform) =>
        RestorableDefaults(folders, home, platform).Where(pattern => !excludes.Contains(pattern, platform.PathStyle.Comparer)).Concat(excludes).ToList();

    public static string Label(string pattern, string home, PathStyle style)
    {
        var literal = style.HasDriveLetters ? pattern.Replace("[[]", "[") : UnixEscape().Replace(pattern, match => match.Groups[1].Value[..1]);
        return literal.Length >= 3 && literal.StartsWith("**", StringComparison.Ordinal) && style.IsSeparator(literal[2]) ? literal[3..] : Format.AbbreviatedPath(literal, home, style);
    }

    public static IReadOnlyList<string> Matching(IReadOnlyList<string> patterns, string query, string home, PathStyle style)
    {
        var needle = query.Trim();
        if (needle.Length == 0) return patterns;
        return patterns.Where(pattern =>
            pattern.Contains(needle, StringComparison.CurrentCultureIgnoreCase)
            || Label(pattern, home, style).Contains(needle, StringComparison.CurrentCultureIgnoreCase)).ToList();
    }

    private static string UnixLiteral(char character) => character == '\\' ? @"[\\]" : $"[{character}]";

    [GeneratedRegex(@"\[([\[*?]|\\\\)\]")]
    private static partial Regex UnixEscape();

    public static string ExpandHome(string pattern, string home, PathStyle style)
    {
        if (pattern == "~") return PatternForPath(home, style);
        return pattern.Length >= 2 && pattern[0] == '~' && style.IsSeparator(pattern[1]) ? PatternForPath(home, style) + pattern[1..] : pattern;
    }
}
