using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal static class HumanRenderer
{
    public static string[] HelpLines() =>
    [
        Format(Text.CliUsageHelp, Verbs.Executable),
        string.Empty,
        Entry(Verbs.Version, Text.CliVersionHelp),
        Entry(Verbs.Status, Text.CliStatusHelp),
        Entry(Verbs.Doctor, Text.CliDoctorHelp),
        Entry(Format(Text.CliHelpOptionValue, Verbs.Status, Verbs.Check), Format(Text.CliCheckHelp, Verbs.Status)),
        string.Empty,
        Text.CliGlobalOptionsHelp,
        Entry(Format(Text.CliHelpAliases, Verbs.ShortHelp, Verbs.Help), Text.CliHelpHelp),
        Entry(Verbs.VersionFlag, Text.CliVersionHelp),
        Entry(Verbs.Json, Format(Text.CliJsonHelp, Verbs.NonInteractive)),
        Entry(Verbs.NonInteractive, Text.CliNonInteractiveHelp),
        Entry(Verbs.Yes, Text.CliYesHelp),
        Entry(Format(Text.CliHelpOptionValue, Format(Text.CliHelpAliases, Verbs.ShortBackup, Verbs.Backup), Verbs.BackupName), Text.CliBackupHelp),
        Entry(Format(Text.CliHelpOptionValue, Verbs.Wait, Verbs.WaitSeconds), Text.CliWaitHelp),
        Entry(Verbs.EndFlags, Text.CliEndFlagsHelp),
    ];

    public static void Help(TextWriter output, string[] lines)
    {
        foreach (var line in lines) output.WriteLine(line);
    }

    public static void Status(TextWriter output, StatusResult result)
    {
        output.WriteLine(result.SetUp ? Text.CliStatusSetUp : Text.CliStatusNotSetUp);
        output.WriteLine(DiagnosticText.Service(result.Service));
        output.WriteLine(DiagnosticText.Helper(result.Helper));
    }

    public static void Doctor(TextWriter output, DoctorResult result)
    {
        foreach (var check in result.Checks)
        {
            output.WriteLine(Format(Text.CliDoctorLine, check.Id, check.Status, check.Message));
        }
    }

    private static string Entry(string syntax, string sentence) => Format(Text.CliHelpEntry, syntax, sentence);

    private static string Format(string text, params object[] values) => string.Format(CultureInfo.CurrentCulture, text, values);
}
