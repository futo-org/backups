using System.Text;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class AutostartEntryTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-autostart-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public void EnablingWritesADesktopEntryThatStartsInTheBackground()
    {
        var entry = new AutostartEntry(Path.Combine(directory, "autostart"), "org.futo.Backups", "/usr/bin/futo-backups");

        entry.Enable("--background");

        Assert.True(entry.IsEnabled);
        var lines = File.ReadAllLines(entry.FilePath);
        Assert.Contains("Exec=/usr/bin/futo-backups --background", lines);
        Assert.Contains("Icon=org.futo.Backups", lines);
    }

    [Fact]
    public void DisablingRemovesTheEntry()
    {
        var entry = new AutostartEntry(directory, "org.futo.Backups", "/usr/bin/futo-backups");
        entry.Enable("--background");

        entry.Disable();

        Assert.False(entry.IsEnabled);
        Assert.False(File.Exists(entry.FilePath));
    }

    [Theory]
    [InlineData("Hidden=true")]
    [InlineData("X-GNOME-Autostart-enabled=false")]
    public void AnEntryTheDesktopTurnedOffCountsAsDisabled(string line)
    {
        var entry = new AutostartEntry(directory, "org.futo.Backups", "/usr/bin/futo-backups");
        File.WriteAllText(entry.FilePath, $"[Desktop Entry]\nType=Application\nExec=/usr/bin/futo-backups --background\n{line}\n");

        Assert.False(entry.IsEnabled);
    }

    [Theory]
    [InlineData("/usr/bin/futo-backups", "/usr/bin/futo-backups")]
    [InlineData("/opt/FUTO Backups/futo-backups", @"""/opt/FUTO Backups/futo-backups""")]
    [InlineData("/home/ada/$apps/100%/run", @"/usr/bin/env ""/home/ada/\\$apps/100%%/run""")]
    [InlineData(@"/opt/back\slash/run", @"""/opt/back\\\\slash/run""")]
    [InlineData("/opt/tab\there/run", @"""/opt/tab\there/run""")]
    public void ExecutablePathsAreQuotedAndEscapedAsTheDesktopEntrySpecRequires(string path, string expected) =>
        Assert.Equal(expected, AutostartEntry.ExecCommand(path));

    [Theory]
    [InlineData("/usr/bin/futo-backups")]
    [InlineData("/opt/FUTO Backups/futo-backups")]
    [InlineData("/home/ada/$apps/100%/run")]
    [InlineData("/home/ada/Downloads/FUTO%20Backups.AppImage")]
    [InlineData("/opt/a=b/run")]
    [InlineData(@"/opt/back\slash/""quoted""/`tick`/\$HOME/run")]
    [InlineData("/opt/line\nbreak/tab\there/return\r/run")]
    public void TheEntryStartsTheExecutableAtItsExactPath(string executable)
    {
        var entry = new AutostartEntry(directory, "org.futo.Backups", executable);

        entry.Enable("--background");

        var exec = Assert.Single(File.ReadAllLines(entry.FilePath), line => line.StartsWith("Exec=", StringComparison.Ordinal));
        var arguments = ExecArguments(exec["Exec=".Length..]);
        var program = arguments[0] == "/usr/bin/env" ? arguments[1].Replace("%%", "%", StringComparison.Ordinal) : arguments[0];
        Assert.Equal(executable, program);
        Assert.Equal("--background", arguments[^1]);
        Assert.Equal(arguments[0] == "/usr/bin/env" ? 3 : 2, arguments.Count);
    }

    [Fact]
    public void AnExecutableNoLauncherCanStartIsRefusedWithoutWritingAnEntry()
    {
        var entry = new AutostartEntry(directory, "org.futo.Backups", "/opt/a=b/100%/run");

        Assert.Throws<NotSupportedException>(() => entry.Enable("--background"));

        Assert.False(File.Exists(entry.FilePath));
    }

    private static List<string> ExecArguments(string value)
    {
        var line = new StringBuilder();
        for (var index = 0; index < value.Length; index++)
        {
            if (value[index] != '\\')
            {
                line.Append(value[index]);
                continue;
            }

            index++;
            line.Append(value[index] switch
            {
                's' => ' ',
                'n' => '\n',
                't' => '\t',
                'r' => '\r',
                '\\' => '\\',
                var other => throw new FormatException($"A desktop entry string has no escape \\{other}"),
            });
        }

        var arguments = new List<string>();
        var text = line.ToString();
        for (var index = 0; index < text.Length; index++)
        {
            if (text[index] == ' ') continue;
            var argument = new StringBuilder();
            if (text[index] != '"')
            {
                for (; index < text.Length && text[index] != ' '; index++)
                {
                    argument.Append(text[index]);
                }
            }
            else
            {
                for (index++; text[index] != '"'; index++)
                {
                    if (text[index] == '\\')
                    {
                        index++;
                        Assert.Contains(text[index], "\"`$\\");
                    }

                    argument.Append(text[index]);
                }
            }

            arguments.Add(argument.ToString());
        }

        return arguments;
    }
}
