using System.Text;

namespace FutoBackups.Linux.Platform;

public sealed record OsRelease(string Id, string VersionId, string PrettyName)
{
    public static readonly string[] Locations = ["/etc/os-release", "/usr/lib/os-release"];

    public static OsRelease Read()
    {
        var file = Locations.FirstOrDefault(File.Exists);
        return Parse(file is null ? string.Empty : File.ReadAllText(file));
    }

    public static OsRelease Parse(string contents)
    {
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var line in contents.Split('\n').Select(line => line.Trim()))
        {
            if (line.Length == 0 || line.StartsWith('#')) continue;
            var equals = line.IndexOf('=', StringComparison.Ordinal);
            if (equals <= 0) continue;
            values[line[..equals]] = line[(equals + 1)..] switch
            {
                ['\'', .. var literal, '\''] => literal,
                ['"', .. var quoted, '"'] => Unescaped(quoted, next => next is '"' or '\\' or '$' or '`'),
                var bare => Unescaped(bare, _ => true),
            };
        }

        return new OsRelease(values.GetValueOrDefault("ID", "linux"), values.GetValueOrDefault("VERSION_ID", string.Empty), values.GetValueOrDefault("PRETTY_NAME", "Linux"));
    }

    private static string Unescaped(string value, Func<char, bool> escapable)
    {
        var unescaped = new StringBuilder(value.Length);
        for (var index = 0; index < value.Length; index++)
        {
            if (value[index] == '\\' && index + 1 < value.Length && escapable(value[index + 1]))
            {
                index++;
            }

            unescaped.Append(value[index]);
        }

        return unescaped.ToString();
    }
}
