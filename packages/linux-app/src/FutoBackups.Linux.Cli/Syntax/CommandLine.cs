using System.Globalization;

using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Cli.Syntax;

internal sealed record CommandLine(string? Verb, IReadOnlyDictionary<string, List<string>> Flags, string? Error)
{
    public string[] Arguments { get; init; } = [];
    public bool Json => Has(Verbs.Json);
    public bool NonInteractive => Json || Has(Verbs.NonInteractive);
    public bool Has(string flag) => Flags.ContainsKey(flag);

    public string? Value(string flag) => Flags.GetValueOrDefault(flag)?.LastOrDefault();
    public IReadOnlyList<string> Values(string flag) => Flags.GetValueOrDefault(flag) ?? [];

    public static CommandLine Parse(string[] args)
    {
        var flags = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        var positionals = new List<string>();
        string? error = null;
        foreach (var token in Tokenize(args))
        {
            if (!token.IsFlag)
            {
                positionals.Add(token.Name);
                continue;
            }

            var name = token.Name switch
            {
                Verbs.ShortBackup => Verbs.Backup,
                Verbs.ShortHelp => Verbs.Help,
                _ => token.Name,
            };
            switch (name)
            {
                case Verbs.Backup or Verbs.Wait or Verbs.DeviceName or Verbs.ServerOption or Verbs.ImportKey or Verbs.SaveKey
                    or Verbs.Name or Verbs.Folder or Verbs.Exclude or Verbs.ScheduleOption or Verbs.Retention
                    or Verbs.Target or Verbs.PathOption or Verbs.Limit or Verbs.QuietHours or Verbs.Runs or Verbs.Existing
                    or Verbs.Image or Verbs.Theme:
                    if (string.IsNullOrWhiteSpace(token.Value))
                    {
                        error ??= Format(Text.CliMissingFlagValue, token.Name);
                        continue;
                    }

                    if (name == Verbs.Wait && !IsWait(token.Value)) error ??= Format(Text.CliInvalidWait, name);
                    break;
                case Verbs.KeepRemote or Verbs.ReconnectExisting:
                    if (flags.ContainsKey(name)) error ??= Text.CliLifecycleUsage;
                    if (token.Value is not null) error ??= Format(Text.CliUnexpectedFlagValue, token.Name);
                    break;
                case Verbs.Help or Verbs.VersionFlag or Verbs.Json or Verbs.NonInteractive or Verbs.Yes or Verbs.Check
                    or Verbs.AcceptTelemetry or Verbs.NoDefaults or Verbs.Share or Verbs.IncludePaths or Verbs.All or Verbs.RunNow
                    or Verbs.Follow or Verbs.Detach or Verbs.StartService:
                    if (token.Value is not null)
                    {
                        if (name == Verbs.Json) flags.TryAdd(name, []);
                        error ??= Format(Text.CliUnexpectedFlagValue, token.Name);
                        continue;
                    }

                    break;
                default:
                    error ??= Format(Text.CliUnknownFlag, token.Name);
                    continue;
            }

            if (!flags.TryGetValue(name, out var values))
            {
                flags.Add(name, values = []);
            }

            if (token.Value is not null) values.Add(token.Value);
        }

        if (flags.ContainsKey(Verbs.Help)) return new CommandLine(null, flags, null);

        if (Verbs.ParseLifecycle(positionals, flags, error) is { } lifecycle) return lifecycle;

        var verb = positionals.Count > 0 ? positionals[0] : null;
        if (verb is not null && !Verbs.Commands.Contains(verb)) error ??= Format(Text.CliUnknownVerb, verb);
        var arguments = positionals.Skip(1).ToArray();
        var operation = verb is not null && Verbs.Operations.Contains(verb);
        if (operation && !OperationSyntax.Valid(verb, arguments, flags)) error ??= Text.CliOperationUsage;
        if (!operation && arguments.Length != 0) error ??= Format(Text.CliUnexpectedArgument, arguments[0]);
        if (flags.ContainsKey(Verbs.Check) && verb != Verbs.Status) error ??= Format(Text.CliUnknownFlag, Verbs.Check);
        if (flags.ContainsKey(Verbs.VersionFlag)) verb = Verbs.Version;
        foreach (var (flag, values) in flags)
        {
            if ((flag == Verbs.StartService && verb != Verbs.Setup) ||
                (flag == Verbs.Detach && verb != Verbs.Run) || (flag == Verbs.Follow && verb != Verbs.Status) ||
                (Verbs.IsOperationOption(flag) && !operation && !(flag == Verbs.RunNow && verb == Verbs.Setup)) ||
                (Verbs.IsSetupOption(flag) && verb != Verbs.Setup &&
                    !(verb == Verbs.BackupField && arguments is [Verbs.Add, _] &&
                        flag is Verbs.Folder or Verbs.Exclude or Verbs.NoDefaults or Verbs.ScheduleOption or Verbs.Retention)) ||
                (Verbs.IsLoginOption(flag) && verb is not (Verbs.Setup or Verbs.Login)) ||
                (flag == Verbs.Backup && verb is Verbs.Setup or Verbs.Login or Verbs.Logout))
            {
                error ??= Format(Text.CliUnknownFlag, flag);
            }

            if (values.Count > 1 && flag is not (Verbs.Folder or Verbs.Exclude or Verbs.Backup or Verbs.Wait or Verbs.PathOption))
            {
                error ??= Format(Text.CliRepeatedFlag, flag);
            }
        }

        if (flags.ContainsKey(Verbs.ImportKey) && flags.ContainsKey(Verbs.SaveKey)) error ??= Text.CliKeyOptionsConflict;
        if (verb is Verbs.Setup or Verbs.Login or Verbs.Logout && positionals.Count > 1) error = Text.CliInvalidArguments;
        if (verb == Verbs.Daemon && flags.Count != 0) error = Text.CliOperationUsage;
        if (verb == Verbs.Key && error is not null) error = Text.CliOperationUsage;
        if (verb is null) error ??= Format(Text.CliMissingVerb, Verbs.Help);
        return new CommandLine(verb, flags, error) { Arguments = arguments };
    }

    private static IEnumerable<Token> Tokenize(string[] args)
    {
        var parseFlags = true;
        for (var index = 0; index < args.Length; index++)
        {
            var argument = args[index];
            if (parseFlags && argument == Verbs.EndFlags)
            {
                parseFlags = false;
                continue;
            }

            if (!parseFlags || !LooksLikeFlag(argument))
            {
                yield return new Token(argument, null, false);
                continue;
            }

            var equals = argument.IndexOf(Verbs.FlagAssignment);
            if (equals >= 0)
            {
                yield return new Token(argument[..equals], argument[(equals + 1)..], true);
                continue;
            }

            var takesValue = argument is Verbs.Backup or Verbs.ShortBackup or Verbs.Wait || Verbs.IsLoginOption(argument)
                || Verbs.IsOperationValue(argument)
                || (Verbs.IsSetupOption(argument) && argument is not (Verbs.NoDefaults or Verbs.AcceptTelemetry));
            var value = takesValue && index + 1 < args.Length && !LooksLikeFlag(args[index + 1])
                ? args[++index]
                : null;
            yield return new Token(argument, value, true);
        }
    }

    private static bool LooksLikeFlag(string argument) => argument.Length > 1 && argument[0] == Verbs.FlagPrefix;

    private static bool IsWait(string value) =>
        double.TryParse(value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var seconds) && seconds is >= 0 and <= int.MaxValue;

    private static string Format(string sentence, string argument) => string.Format(CultureInfo.CurrentCulture, sentence, argument);

    private readonly record struct Token(string Name, string? Value, bool IsFlag);
}
