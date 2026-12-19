using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Cli.Syntax;

internal static partial class Verbs
{
    public const string NameSeparator = ", ";
    public const string Unlink = "unlink";
    public const string Rename = "rename";
    public const string KeepRemote = "--keep-remote";
    public const string ReconnectExisting = "--reconnect-existing";
    public const string ConfirmInBrowser = "confirmInBrowser";
    public const string OldName = "OLD";
    public const string NewName = "NEW";
    public const string RemoteKept = "remoteKept";
    public const string Linked = "linked";
    public const string Remaining = "remaining";

    public static bool IsLifecycle(string? verb, IReadOnlyList<string> arguments) =>
        verb == Unlink || (verb == BackupField && arguments is [Remove or Rename, ..]);

    public static CommandLine? ParseLifecycle(List<string> words, Dictionary<string, List<string>> flags, string? error)
    {
        var verb = words.FirstOrDefault();
        var arguments = words.Skip(1).ToArray();
        if (!IsLifecycle(verb, arguments))
        {
            if (flags.ContainsKey(KeepRemote) || (flags.ContainsKey(ReconnectExisting) &&
                (verb != Setup || flags.ContainsKey(SaveKey)))) return new(verb, flags, Text.CliLifecycleUsage);
            return null;
        }

        var valid = verb == Unlink ? arguments.Length == 0 : arguments is [Remove, _] or [Rename, _, _];
        if (!valid || flags.Keys.Any(flag => flag is not (Json or NonInteractive or Yes or Wait) &&
            !(flag == KeepRemote && arguments is [Remove, _]))) error ??= Text.CliLifecycleUsage;
        if (arguments.Skip(1).Any(name => !BackupOptions.ValidName(name))) error ??= Text.CliInvalidName;
        return new CommandLine(verb, flags, error) { Arguments = arguments };
    }
}
