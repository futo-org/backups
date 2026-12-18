using System.Globalization;

using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Cli.Syntax;

internal sealed record CommandLine(string? Verb, IReadOnlyDictionary<string, List<string>> Flags, string? Error)
{
    public bool Json => Has(Verbs.Json);
    public bool NonInteractive => Json || Has(Verbs.NonInteractive);
    public bool Has(string flag) => Flags.ContainsKey(flag);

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
                case Verbs.Backup or Verbs.Wait:
                    if (string.IsNullOrWhiteSpace(token.Value))
                    {
                        error ??= Format(Text.CliMissingFlagValue, token.Name);
                        continue;
                    }

                    if (name == Verbs.Wait && !IsWait(token.Value)) error ??= Format(Text.CliInvalidWait, name);
                    break;
                case Verbs.Help or Verbs.VersionFlag or Verbs.Json or Verbs.NonInteractive or Verbs.Yes or Verbs.Check:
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

        var verb = positionals.Count > 0 ? positionals[0] : null;
        if (verb is not null && !Verbs.Commands.Contains(verb)) error ??= Format(Text.CliUnknownVerb, verb);
        if (positionals.Count > 1) error ??= Format(Text.CliUnexpectedArgument, positionals[1]);
        if (flags.ContainsKey(Verbs.Check) && verb != Verbs.Status) error ??= Format(Text.CliUnknownFlag, Verbs.Check);
        if (flags.ContainsKey(Verbs.VersionFlag)) verb = Verbs.Version;
        if (verb is null) error ??= Format(Text.CliMissingVerb, Verbs.Help);
        return new CommandLine(verb, flags, error);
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

            var takesValue = argument is Verbs.Backup or Verbs.ShortBackup or Verbs.Wait;
            var value = takesValue && index + 1 < args.Length && !LooksLikeFlag(args[index + 1])
                ? args[++index]
                : null;
            yield return new Token(argument, value, true);
        }
    }

    private static bool LooksLikeFlag(string argument) => argument.Length > 1 && argument[0] == Verbs.FlagPrefix;

    private static bool IsWait(string value) =>
        double.TryParse(value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var seconds) && double.IsFinite(seconds);

    private static string Format(string sentence, string argument) => string.Format(CultureInfo.CurrentCulture, sentence, argument);

    private readonly record struct Token(string Name, string? Value, bool IsFlag);
}
