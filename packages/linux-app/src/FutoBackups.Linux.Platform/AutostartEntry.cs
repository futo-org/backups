using System.Text;

namespace FutoBackups.Linux.Platform;

public sealed class AutostartEntry(string autostartDirectory, string applicationId, string executable)
{
    private const string Marker = "X-FUTO-Backups-Autostart=true";

    public string FilePath => Path.Combine(autostartDirectory, applicationId + ".desktop");

    public bool IsEnabled
    {
        get
        {
            if (!File.Exists(FilePath)) return false;
            var lines = File.ReadAllLines(FilePath).Select(line => line.Trim()).ToList();
            return !lines.Contains("Hidden=true") && !lines.Contains("X-GNOME-Autostart-enabled=false");
        }
    }

    public void Enable(string backgroundArgument)
    {
        var command = ExecCommand(executable);
        Directory.CreateDirectory(autostartDirectory);
        var contents = new StringBuilder()
            .Append("[Desktop Entry]\n")
            .Append("Type=Application\n")
            .Append("Name=FUTO Backups\n")
            .Append("Exec=").Append(command).Append(' ').Append(backgroundArgument).Append('\n')
            .Append("Icon=").Append(applicationId).Append('\n')
            .Append("NoDisplay=true\n")
            .Append("X-GNOME-Autostart-enabled=true\n")
            .Append(Marker).Append('\n')
            .ToString();
        var temporary = FilePath + ".tmp";
        File.WriteAllText(temporary, contents);
        File.Move(temporary, FilePath, true);
    }

    public void Disable()
    {
        if (File.Exists(FilePath))
        {
            File.Delete(FilePath);
        }
    }

    public static string ExecCommand(string path)
    {
        var quoted = EscapedString(QuotedArgument(path)).Replace("%", "%%", StringComparison.Ordinal);
        if (!path.Contains('%', StringComparison.Ordinal)) return quoted;
        // GLib and systemd look for the program before they decode %%, and env reads an argument holding = as a variable.
        return path.Contains('=', StringComparison.Ordinal) ? throw new NotSupportedException("Autostart cannot start a program whose path holds both % and =") : "/usr/bin/env " + quoted;
    }

    private static string QuotedArgument(string argument)
    {
        if (argument.All(character => char.IsAsciiLetterOrDigit(character) || "/._-+".Contains(character, StringComparison.Ordinal))) return argument;
        var quoted = new StringBuilder("\"");
        foreach (var character in argument)
        {
            if (character is '"' or '`' or '$' or '\\')
            {
                quoted.Append('\\');
            }

            quoted.Append(character);
        }

        return quoted.Append('"').ToString();
    }

    private static string EscapedString(string value) => value
        .Replace("\\", @"\\", StringComparison.Ordinal)
        .Replace("\n", @"\n", StringComparison.Ordinal)
        .Replace("\r", @"\r", StringComparison.Ordinal)
        .Replace("\t", @"\t", StringComparison.Ordinal);
}
