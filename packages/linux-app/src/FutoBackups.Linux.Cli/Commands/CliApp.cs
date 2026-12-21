using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class CliApp(ITerminal terminal, Func<uint> effectiveUserId, string version, RunCommand run, TimeProvider? clock = null)
{
    public CliApp(ITerminal terminal, Func<uint> effectiveUserId, string version, MachineDiagnostics diagnostics, AccountHost host)
        : this(terminal, effectiveUserId, version, new LocalCommands(diagnostics, host, version).RunOnceAsync, host.Clock)
    {
    }

    public async Task<int> RunAsync(string[] args, CancellationToken cancellation = default)
    {
        if (args.Length == 0 && terminal is IDashboardScreen { Available: true }) args = [Verbs.Tui];
        var command = CommandLine.Parse(args);
        try
        {
            if (command.NonInteractive && terminal is IDashboardScreen screen) screen.UsePlainOutput();
            return await ExecuteAsync(args, command, cancellation);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            return ExitCode.Cancelled;
        }
        catch (Exception)
        {
            return Error(command, Verbs.Failed, Text.CliUnexpectedError, ExitCode.Failed);
        }
    }

    private async Task<int> ExecuteAsync(string[] args, CommandLine command, CancellationToken cancellation)
    {
        if (command.Error is { } error) return Error(command, Verbs.Usage, error);

        if (command.Has(Verbs.Help)) return Help(command);
        if (command.Verb == Verbs.Version) return Version(command);
        if (effectiveUserId() != CliConstants.RootUserId)
        {
            return Error(command, Verbs.RootRequired, string.Format(CultureInfo.CurrentCulture, Text.CliRootRequired, Verbs.Executable));
        }

        if (command.Verb is Verbs.Dashboard or Verbs.Tui || command.Verb == Verbs.Status && command.Has(Verbs.Follow))
        {
            if (!command.NonInteractive && terminal is IDashboardScreen { Available: true } screen)
            {
                var result = await new Dashboard(terminal, screen, run, clock ?? TimeProvider.System).WatchAsync(command, cancellation);
                if (result is { } exit) return exit;
            }

            if (command.Verb is Verbs.Dashboard or Verbs.Tui)
            {
                args = Dashboard.StatusArguments(command, watch: false);
                command = CommandLine.Parse(args);
                if (command.Error is { } invalid) return Error(command, Verbs.Usage, invalid);
            }
        }

        var io = new CommandTerminal(terminal.Output, terminal.Error, terminal.Interactive && !command.NonInteractive,
            command.Value(Verbs.ImportKey) == Verbs.StandardInput, terminal.ReadAsync, cancellation);
        return await run(args, command, io);
    }

    private int Help(CommandLine command)
    {
        var lines = HumanRenderer.HelpLines();
        if (command.Json) JsonRenderer.Result(terminal.Output, lines, CliJsonContext.Default.Lines);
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
}
