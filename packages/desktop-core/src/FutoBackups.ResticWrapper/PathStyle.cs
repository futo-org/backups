namespace FutoBackups.ResticWrapper;

public sealed record PathStyle
{
    public static readonly PathStyle Windows = new() { Separator = '\\', AlternateSeparator = '/', IgnoresCase = true, HasDriveLetters = true };

    public static readonly PathStyle Unix = new() { Separator = '/', AlternateSeparator = '/', IgnoresCase = false, HasDriveLetters = false };

    public static PathStyle Current { get; } = OperatingSystem.IsWindows() ? Windows : Unix;

    private PathStyle()
    {
    }

    public char Separator { get; private init; }

    public char AlternateSeparator { get; private init; }

    public bool IgnoresCase { get; private init; }

    public bool HasDriveLetters { get; private init; }

    public StringComparison Comparison => IgnoresCase ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    public StringComparer Comparer => IgnoresCase ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    public bool IsSeparator(char character) => character == Separator || character == AlternateSeparator;

    public bool PathEquals(string first, string second) => string.Equals(first, second, Comparison);

    public bool IsStrictlyUnder(string ancestor, string path)
    {
        var prefix = ancestor.EndsWith(Separator) ? ancestor : ancestor + Separator;
        return !PathEquals(path, ancestor) && path.StartsWith(prefix, Comparison);
    }

    public bool IsSameOrUnder(string ancestor, string path) => PathEquals(path, ancestor) || IsStrictlyUnder(ancestor, path);

    public string TrimTrailingSeparators(string path)
    {
        var root = RootLength(path);
        var end = path.Length;
        while (end > root && IsSeparator(path[end - 1]))
        {
            end--;
        }

        return path[..end];
    }

    public string FolderName(string path)
    {
        var end = path.Length;
        while (end > 0 && IsSeparator(path[end - 1]))
        {
            end--;
        }

        var start = path.AsSpan(0, end).LastIndexOfAny(Separator, AlternateSeparator) + 1;
        return start == end ? path : path[start..end];
    }

    public string Combine(string directory, string name)
    {
        if (directory.Length == 0) return name;
        return IsSeparator(directory[^1]) ? directory + name : directory + Separator + name;
    }

    public string? Parent(string path)
    {
        var trimmed = TrimTrailingSeparators(path);
        var root = RootLength(trimmed);
        var separator = trimmed.AsSpan(root).LastIndexOfAny(Separator, AlternateSeparator);
        if (separator >= 0) return trimmed[..(root + separator)];
        return root > 0 && root < trimmed.Length ? trimmed[..root] : null;
    }

    public string ToTreePath(string localPath)
    {
        if (!HasDriveLetters) return TrimTrailingSeparators(localPath);
        if (localPath.StartsWith(@"\\", StringComparison.Ordinal) && WindowsRootLength(localPath) is > 0 and var length)
        {
            var root = localPath[..length].Replace('/', '\\');
            var rest = localPath[length..].Trim('\\').Replace('\\', '/');
            return "/" + root.TrimEnd('\\') + (rest.Length > 0 ? "/" + rest : string.Empty);
        }

        var slashed = localPath.Replace('\\', '/').TrimEnd('/');
        if (slashed.Length >= 2 && slashed[1] == ':') return "/" + slashed[0] + slashed[2..];
        return slashed.StartsWith('/') ? slashed : "/" + slashed;
    }

    public string FromTreePath(string treePath)
    {
        if (!HasDriveLetters) return treePath;
        var parts = treePath.TrimStart('/').Split('/');
        if (parts[0].Length == 1 && char.IsAsciiLetter(parts[0][0])) return parts[0] + ":\\" + string.Join('\\', parts[1..]);
        if (parts[0].StartsWith(@"\\", StringComparison.Ordinal)) return string.Join('\\', parts);
        return treePath.Replace('/', '\\');
    }

    private int RootLength(string path)
    {
        if (HasDriveLetters) return WindowsRootLength(path);
        return path.StartsWith('/') ? 1 : 0;
    }

    private static bool IsWindowsSeparator(char character) => character is '\\' or '/';

    private static int WindowsRootLength(string path)
    {
        var length = path.Length;
        var device = path.StartsWith(@"\??\", StringComparison.Ordinal)
            || (length >= 4 && IsWindowsSeparator(path[0]) && IsWindowsSeparator(path[1]) && path[2] is '.' or '?' && IsWindowsSeparator(path[3]));
        var deviceUnc = device && length >= 8 && path[4..7] == "UNC" && IsWindowsSeparator(path[7]);
        if ((!device || deviceUnc) && length > 0 && IsWindowsSeparator(path[0]))
        {
            if (!deviceUnc && (length < 2 || !IsWindowsSeparator(path[1]))) return 1;
            var index = deviceUnc ? 8 : 2;
            var separators = 2;
            while (index < length && (!IsWindowsSeparator(path[index]) || --separators > 0))
            {
                index++;
            }

            return index;
        }

        if (device)
        {
            var index = 4;
            while (index < length && !IsWindowsSeparator(path[index]))
            {
                index++;
            }

            return index < length && index > 4 ? index + 1 : index;
        }

        if (length >= 2 && path[1] == ':' && char.IsAsciiLetter(path[0])) return length > 2 && IsWindowsSeparator(path[2]) ? 3 : 2;
        return 0;
    }
}
