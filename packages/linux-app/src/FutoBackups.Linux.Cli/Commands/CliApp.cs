using System.Globalization;
using System.Text.Json;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class CliApp(ITerminal terminal, Func<uint> effectiveUserId, string version, MachineDiagnostics diagnostics, AccountHost host)
{
    public async Task<int> RunAsync(string[] args, CancellationToken cancellation = default)
    {
        var command = CommandLine.Parse(args);
        try
        {
            return await ExecuteAsync(command, cancellation);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            return Error(command, Verbs.Cancelled, Text.CliCancelled, ExitCode.Cancelled);
        }
        catch (Exception)
        {
            return Error(command, Verbs.Failed, Text.CliUnexpectedError, ExitCode.Failed);
        }
    }

    private async Task<int> ExecuteAsync(CommandLine command, CancellationToken cancellation)
    {
        if (command.Error is { } error) return Error(command, Verbs.Usage, error);

        if (command.Has(Verbs.Help)) return Help(command);
        if (command.Verb == Verbs.Version) return Version(command);
        if (effectiveUserId() != CliConstants.RootUserId)
        {
            return Error(command, Verbs.RootRequired, string.Format(CultureInfo.CurrentCulture, Text.CliRootRequired, Verbs.Executable));
        }

        return command.Verb switch
        {
            Verbs.Setup or Verbs.Login or Verbs.Logout => new AccountCommand(host, version, terminal, command).Run(cancellation),
            Verbs.Status => await StatusAsync(command, cancellation),
            Verbs.Doctor => await DoctorAsync(command, cancellation),
            _ => Error(command, Verbs.Usage, string.Format(CultureInfo.CurrentCulture, Text.CliUnknownVerb, command.Verb)),
        };
    }

    private int Help(CommandLine command)
    {
        var lines = HumanRenderer.HelpLines();
        if (command.Json) JsonRenderer.Result(terminal.Output, lines, CliJsonContext.Default.Help);
        else HumanRenderer.Help(terminal.Output, lines);
        return ExitCode.Done;
    }

    private int Version(CommandLine command)
    {
        if (command.Json) JsonRenderer.Result(terminal.Output, new VersionResult(version), CliJsonContext.Default.Version);
        else terminal.Output.WriteLine(version);
        return ExitCode.Done;
    }

    private int Error(CommandLine command, string code, string message, int exitCode = ExitCode.Usage)
    {
        if (command.Json) JsonRenderer.Error(terminal.Output, code, message);
        else terminal.Error.WriteLine(message);
        return exitCode;
    }

    private async Task<int> StatusAsync(CommandLine command, CancellationToken cancellation)
    {
        StatusResult result;
        try
        {
            result = await diagnostics.StatusAsync(cancellation);
        }
        catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException or JsonException)
        {
            if (command.Json) JsonRenderer.Error(terminal.Output, Verbs.Storage, Text.CliStorageFailure);
            else terminal.Error.WriteLine(Text.CliStorageFailure);
            return ExitCode.Storage;
        }

        if (command.Json) JsonRenderer.Result(terminal.Output, result, CliJsonContext.Default.Status);
        else HumanRenderer.Status(terminal.Output, result);

        if (!result.SetUp) return ExitCode.NotSetUp;
        return command.Has(Verbs.Check) && result.Service != ServiceState.Active ? ExitCode.Failed : ExitCode.Done;
    }

    private async Task<int> DoctorAsync(CommandLine command, CancellationToken cancellation)
    {
        var result = await diagnostics.DoctorAsync(cancellation);
        if (command.Json) JsonRenderer.Result(terminal.Output, result, CliJsonContext.Default.Doctor);
        else HumanRenderer.Doctor(terminal.Output, result);

        return result.Checks.Any(check => check.Status == Verbs.Failed) ? ExitCode.Failed : ExitCode.Done;
    }
}
