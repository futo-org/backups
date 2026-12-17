using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Util;

public sealed class ExcludePattern
{
    private abstract record Part;

    private sealed record Root : Part;

    private sealed record AnyDepth : Part;

    private sealed record Literal(string Text) : Part;

    private sealed record Glob(int[] Pattern, bool Escapes, bool MatchesAnyName) : Part;

    private const string RootComponent = "/";

    private const string AnyEntry = "\0";

    private const string PossibleEntry = "\0\0";

    private readonly Part[] parts;
    private readonly PathStyle style;
    private readonly string? lastLiteral;

    private ExcludePattern(Part[] parts, PathStyle style)
    {
        this.parts = parts;
        this.style = style;
        lastLiteral = parts[^1] is Literal literal ? literal.Text : null;
    }

    public static ExcludePattern? Parse(string pattern, PathStyle style)
    {
        if (pattern.Length == 0 || pattern.StartsWith('!')) return null;
        var escapes = style.Separator != '\\';
        char[] special = escapes ? ['[', ']', '*', '?', '\\'] : ['[', ']', '*', '?'];
        var parts = new List<Part>();
        foreach (var component in Components(pattern, style))
        {
            if (component == RootComponent)
            {
                parts.Add(new Root());
            }
            else if (component == "**")
            {
                if (parts.LastOrDefault() is not AnyDepth) parts.Add(new AnyDepth());
            }
            else if (component.IndexOfAny(special) >= 0)
            {
                if (ParseGlob(component, escapes, style) is not { } glob) return null;
                parts.Add(glob);
            }
            else
            {
                parts.Add(new Literal(component));
            }
        }

        if (parts is [AnyDepth]) parts[0] = new Glob(['*'], escapes, true);
        return new ExcludePattern(parts.ToArray(), style);
    }

    public bool Matches(string path) => Match(parts, Components(path, style), false);

    public bool MatchesEverythingIn(string folder) => Match(parts, [.. Components(folder, style), AnyEntry], false);

    internal bool MayMatchChildOf(string folder) => Match(parts, [.. Components(folder, style), PossibleEntry], false);

    internal bool Matches(IReadOnlyList<string> components, bool endAnchored)
    {
        if (endAnchored && lastLiteral is not null && components[^1] != lastLiteral) return false;
        return Match(parts, components, endAnchored);
    }

    internal static List<string> Components(string path, PathStyle style)
    {
        var cleaned = CleanPath(path, style);
        var components = (style.IgnoresCase ? cleaned.ToLowerInvariant() : cleaned).Split('/').ToList();
        if (components[0].Length == 0)
        {
            components[0] = RootComponent;
        }

        if (components.Count == 2 && components[1].Length == 0)
        {
            components.RemoveAt(1);
        }

        return components;
    }

    internal static string CleanPath(string path, PathStyle style)
    {
        if (path.Length == 0) return ".";
        var slashed = path.Replace(style.Separator, '/');
        var rooted = slashed.StartsWith('/');
        var kept = new List<string>();
        foreach (var component in slashed.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            switch (component)
            {
                case ".":
                    continue;
                case "..":
                    if (kept.Count > 0 && kept[^1] != "..")
                    {
                        kept.RemoveAt(kept.Count - 1);
                    }
                    else if (!rooted)
                    {
                        kept.Add(component);
                    }

                    break;
                default:
                    kept.Add(component);
                    break;
            }
        }

        var joined = string.Join('/', kept);
        if (rooted) return "/" + joined;
        return joined.Length == 0 ? "." : joined;
    }

    private static bool Match(IReadOnlyList<Part> parts, IReadOnlyList<string> path, bool endAnchored)
    {
        var current = new bool[parts.Count + 1];
        var next = new bool[current.Length];
        var rooted = parts[0] is Root;
        for (var offset = 0; offset < path.Count; offset++)
        {
            var component = path[offset];
            if (rooted ? offset == 0 : component != RootComponent) current[0] = true;
            for (var index = 0; index < parts.Count; index++)
            {
                if (!current[index]) continue;
                if (parts[index] is AnyDepth)
                {
                    current[index + 1] = true;
                    next[index] = component != RootComponent;
                }
                else if (PartMatches(parts[index], component))
                {
                    next[index + 1] = true;
                }
            }

            if (!endAnchored && (current[^1] || next[^1])) return true;
            (current, next) = (next, current);
            Array.Clear(next);
        }

        for (var index = 0; index < parts.Count; index++)
        {
            if (current[index] && parts[index] is AnyDepth) current[index + 1] = true;
        }

        return current[^1];
    }

    private static bool PartMatches(Part part, string component) => part switch
    {
        Root => component == RootComponent,
        _ when component == RootComponent => false,
        _ when component == AnyEntry => part is Glob { MatchesAnyName: true },
        _ when component == PossibleEntry => part is Literal or Glob,
        Literal literal => literal.Text == component,
        Glob glob => GlobMatches(glob.Pattern, component, glob.Escapes),
        _ => false,
    };

    private static bool GlobMatches(int[] pattern, string text, bool escapes)
    {
        var name = Scalars(text);
        var patternIndex = 0;
        var nameIndex = 0;
        int? starPattern = null;
        var starName = 0;
        while (nameIndex < name.Length)
        {
            if (patternIndex < pattern.Length && Step(pattern, patternIndex, name[nameIndex], escapes) is { } next)
            {
                if (pattern[patternIndex] == '*')
                {
                    starPattern = patternIndex;
                    starName = nameIndex;
                    patternIndex++;
                    continue;
                }

                patternIndex = next;
                nameIndex++;
                continue;
            }

            if (starPattern is not { } star) return false;
            starName++;
            nameIndex = starName;
            patternIndex = star + 1;
        }

        while (patternIndex < pattern.Length && pattern[patternIndex] == '*')
        {
            patternIndex++;
        }

        return patternIndex == pattern.Length;
    }

    private static int[] Scalars(string text) => text.EnumerateRunes().Select(rune => rune.Value).ToArray();

    private static int? Step(int[] pattern, int index, int character, bool escapes)
    {
        if (escapes && pattern[index] == '\\') return index + 1 < pattern.Length && pattern[index + 1] == character ? index + 2 : null;
        switch (pattern[index])
        {
            case '*':
                return index;
            case '?':
                return index + 1;
            case '[':
                if (ParseClass(pattern, index, escapes) is not { } parsed) return null;
                var inClass = parsed.Ranges.Any(range => character >= range.Low && character <= range.High);
                return inClass != parsed.Negated ? parsed.End : null;
            default:
                return pattern[index] == character ? index + 1 : null;
        }
    }

    private static (List<(int Low, int High)> Ranges, bool Negated, int End)? ParseClass(int[] pattern, int start, bool escapes)
    {
        var index = start + 1;
        var negated = false;
        if (index < pattern.Length && pattern[index] == '^')
        {
            negated = true;
            index++;
        }

        var ranges = new List<(int Low, int High)>();
        while (true)
        {
            if (index < pattern.Length && pattern[index] == ']' && ranges.Count > 0) return (ranges, negated, index + 1);
            if (ClassCharacter(pattern, ref index, escapes) is not { } low) return null;
            var high = low;
            if (index < pattern.Length && pattern[index] == '-')
            {
                index++;
                if (ClassCharacter(pattern, ref index, escapes) is not { } upper) return null;
                high = upper;
            }

            if (low > high) return null;
            ranges.Add((low, high));
        }
    }

    private static int? ClassCharacter(int[] pattern, ref int index, bool escapes)
    {
        if (index >= pattern.Length) return null;
        if (escapes && pattern[index] == '\\')
        {
            index++;
            return index < pattern.Length ? pattern[index++] : null;
        }

        if (pattern[index] == '-' || pattern[index] == ']') return null;
        return pattern[index++];
    }

    private static Glob? ParseGlob(string glob, bool escapes, PathStyle style)
    {
        var pattern = Scalars(glob);
        var index = 0;
        var hasStar = false;
        var required = 0;
        var anyCharacter = true;
        while (index < pattern.Length)
        {
            switch (pattern[index])
            {
                case '*':
                    hasStar = true;
                    index++;
                    break;
                case '?':
                    required++;
                    index++;
                    break;
                case '[':
                    if (ParseClass(pattern, index, escapes) is not { } parsed) return null;
                    anyCharacter &= ClassMatchesAnyCharacter(parsed.Ranges, parsed.Negated, style);
                    required++;
                    index = parsed.End;
                    break;
                default:
                    if (escapes && pattern[index] == '\\' && ++index == pattern.Length) return null;
                    anyCharacter = false;
                    index++;
                    break;
            }
        }

        return new Glob(pattern, escapes, hasStar && required <= 1 && anyCharacter);
    }

    private static bool ClassMatchesAnyCharacter(List<(int Low, int High)> ranges, bool negated, PathStyle style)
    {
        if (negated) return ranges.All(range => !HasNameCharacter(range.Low, range.High, style));
        var firstUncovered = 0;
        foreach (var (low, high) in ranges.OrderBy(range => range.Low))
        {
            if (HasNameCharacter(firstUncovered, low - 1, style)) return false;
            firstUncovered = Math.Max(firstUncovered, high + 1);
        }

        return !HasNameCharacter(firstUncovered, 0x10ffff, style);
    }

    private static bool HasNameCharacter(int low, int high, PathStyle style)
    {
        for (var value = low; value <= high; value++)
        {
            if (value is 0 or '/' or (>= 0xd800 and <= 0xdfff)) continue;
            if (style.HasDriveLetters && value is (< 32) or '\\' or ':' or '*' or '?' or '"' or '<' or '>' or '|') continue;
            return true;
        }

        return false;
    }
}
