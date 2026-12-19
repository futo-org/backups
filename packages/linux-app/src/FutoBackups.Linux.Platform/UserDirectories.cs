using System.Text;

namespace FutoBackups.Linux.Platform;

public enum UserDirectory
{
    Desktop,
    Documents,
    Download,
    Music,
    Pictures,
    Videos,
    Templates,
    PublicShare,
}

public sealed class UserDirectories
{
    private static readonly Dictionary<UserDirectory, string> DefaultNames = new()
    {
        [UserDirectory.Desktop] = "Desktop",
        [UserDirectory.Documents] = "Documents",
        [UserDirectory.Download] = "Downloads",
        [UserDirectory.Music] = "Music",
        [UserDirectory.Pictures] = "Pictures",
        [UserDirectory.Videos] = "Videos",
        [UserDirectory.Templates] = "Templates",
        [UserDirectory.PublicShare] = "Public",
    };

    private readonly string home;
    private readonly Dictionary<UserDirectory, string> configured;

    private UserDirectories(string home, Dictionary<UserDirectory, string> configured)
    {
        this.home = home;
        this.configured = configured;
    }

    public static UserDirectories Load(XdgDirectories directories)
    {
        var file = Path.Combine(directories.Config, "user-dirs.dirs");
        try
        {
            return Parse(directories.Home, File.Exists(file) ? File.ReadAllText(file) : string.Empty);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return Parse(directories.Home, string.Empty);
        }
    }

    public static UserDirectories Parse(string home, string userDirsFile)
    {
        var configured = new Dictionary<UserDirectory, string>();
        foreach (var line in userDirsFile.Split('\n').Select(line => line.Trim()))
        {
            if (line.StartsWith('#') || !line.StartsWith("XDG_", StringComparison.Ordinal)) continue;
            var equals = line.IndexOf('=', StringComparison.Ordinal);
            if (equals < 0) continue;
            var key = line[4..equals];
            if (!key.EndsWith("_DIR", StringComparison.Ordinal) || !Enum.TryParse<UserDirectory>(key[..^4], true, out var directory)) continue;
            if (Quoted(line[(equals + 1)..]) is not { } value) continue;
            var path = value == "$HOME" || value.StartsWith("$HOME/", StringComparison.Ordinal) ? Joined(home, Unescaped(value[5..])) : Unescaped(value);
            if (Path.IsPathRooted(path))
            {
                configured[directory] = WithoutTrailingSeparators(path);
            }
        }

        return new UserDirectories(home, configured);
    }

    public string PathOf(UserDirectory directory) =>
        configured.TryGetValue(directory, out var path) && path != WithoutTrailingSeparators(home) ? path : Joined(home, DefaultNames[directory]);

    private static string Joined(string home, string relative) => home.TrimEnd('/') + "/" + relative.TrimStart('/');

    private static string WithoutTrailingSeparators(string path) => path.TrimEnd('/') is { Length: > 0 } trimmed ? trimmed : "/";

    private static string? Quoted(string value) => value.Length >= 2 && value[0] == '"' && value[^1] == '"' ? value[1..^1] : null;

    private static string Unescaped(string value)
    {
        var unescaped = new StringBuilder(value.Length);
        for (var index = 0; index < value.Length; index++)
        {
            if (value[index] == '\\' && index + 1 < value.Length && value[index + 1] is '"' or '\\' or '$' or '`')
            {
                index++;
            }

            unescaped.Append(value[index]);
        }

        return unescaped.ToString();
    }
}
