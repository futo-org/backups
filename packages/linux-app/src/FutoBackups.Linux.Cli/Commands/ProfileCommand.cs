using System.Text.Json;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class ProfileCommand(AccountHost host, string version, ITerminal terminal, CommandLine command)
{
    public int Run(CancellationToken cancellation, StatusResult? status = null)
    {
        try
        {
            if (Verbs.IsLifecycle(command.Verb, command.Arguments))
            {
                var lifecycle = new LifecycleCommand(host, version, terminal, command);
                var reply = Dispatcher.Run(() => lifecycle.RunAsync(cancellation));
                reply.Write();
                return reply.Exit;
            }

            if (status is not null || command.Verb is { } verb && Verbs.Operations.Contains(verb))
            {
                var operation = new OperationHost(host, version, terminal, command);
                var reply = Dispatcher.Run(() => operation.RunAsync(cancellation, status));
                reply.Write();
                return reply.Exit;
            }

            var account = new AccountCommand(host, version, terminal, command);
            new SetupTerminal(terminal, command).Result(Dispatcher.Run(() => account.ExecuteAsync(cancellation)));
            return ExitCode.Done;
        }
        catch (CommandFailure failure)
        {
            return Error(failure);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            return Error(new CommandFailure(ExitCode.Cancelled, Verbs.Cancelled, Text.CliCancelled));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
        {
            return Error(CommandFailure.Storage(Text.CliStorageFailure));
        }
        catch (Exception)
        {
            return Error(CommandFailure.Failed(Text.CliCommandFailed));
        }
    }

    private int Error(CommandFailure failure)
    {
        if (command.Json) JsonRenderer.Error(terminal.Output, failure.Code, failure.Message);
        else terminal.Error.WriteLine(OperationOutput.Safe(failure.Message));
        return failure.Exit;
    }
}
