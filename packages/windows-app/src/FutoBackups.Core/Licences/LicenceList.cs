using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Licences;

public sealed record LicensedComponent(string Name, string Version, string Url, string LicenceText);

public static class LicenceList
{
    private static readonly string Separator = new('=', 80);

    public static IReadOnlyList<LicensedComponent> Load(string directory)
    {
        var licence = ReadText(directory, "LICENSE.txt");
        var notices = ReadText(directory, "THIRD-PARTY-NOTICES.txt");
        return
        [
            .. licence.Length > 0 ? [new LicensedComponent(Text.CommonAppName, licence.Split('\n')[0], "https://github.com/futo-org/backups", licence)] : Array.Empty<LicensedComponent>(),
            .. notices
                .Split($"\n{Separator}\n")
                .Skip(1)
                .Select(section => section.Split('\n', 5))
                .Where(lines => lines.Length == 5)
                .Select(lines => new LicensedComponent(lines[0], lines[1], lines[2], lines[4].TrimEnd('\n'))),
        ];
    }

    private static string ReadText(string directory, string name)
    {
        var path = Path.Combine(directory, name);
        return File.Exists(path) ? File.ReadAllText(path).Replace("\r\n", "\n", StringComparison.Ordinal).TrimEnd('\n') : string.Empty;
    }
}
