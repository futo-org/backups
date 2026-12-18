using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed class CommandFailure(int exit, string code, string message) : Exception(message)
{
    public int Exit { get; } = exit;
    public string Code { get; } = code;

    public static CommandFailure Usage(string message) => new(ExitCode.Usage, Verbs.Usage, message);
    public static CommandFailure Input(string message) => new(ExitCode.InputNeeded, Verbs.InputNeeded, message);
    public static CommandFailure Failed(string message) => new(ExitCode.Failed, Verbs.Failed, message);
    public static CommandFailure Storage(string message) => new(ExitCode.Storage, Verbs.Storage, message);
}
