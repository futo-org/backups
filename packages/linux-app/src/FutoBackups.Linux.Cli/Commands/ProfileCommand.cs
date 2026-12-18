using System.Text.Json;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class ProfileCommand(AccountHost host, string version, CommandTerminal terminal, CommandLine command)
{
    public async Task<int> RunAsync(StatusResult? status = null)
    {
        if (command.Verb == Verbs.Cancel || command.Has(Verbs.Follow) || command.Has(Verbs.Detach))
        {
            throw CommandFailure.Failed(Text.CliServiceRequired);
        }

        if (Verbs.IsLifecycle(command.Verb, command.Arguments))
        {
            var reply = await new LifecycleCommand(host, version, terminal, command).RunAsync(terminal.Disconnected);
            return await reply.SendAsync();
        }

        if (status is not null || command.Verb is { } verb && Verbs.Operations.Contains(verb))
        {
            var operation = new OperationHost(host, version, terminal, command);
            var reply = await operation.RunAsync(terminal.Disconnected, status);
            return await reply.SendAsync();
        }

        var result = await new AccountCommand(host, version, terminal, command).ExecuteAsync(terminal.Disconnected);
        if (command.Verb == Verbs.Setup) terminal.Setup = result;
        else new SetupTerminal(terminal, command).Result(result);
        return ExitCode.Done;
    }

    public static async Task<int> GuardAsync(CommandLine command, CommandTerminal terminal, Func<Task<int>> run)
    {
        try
        {
            return await run();
        }
        catch (CommandFailure failure)
        {
            return Error(failure);
        }
        catch (OperationCanceledException)
        {
            return Error(new CommandFailure(ExitCode.Cancelled, Verbs.Cancelled, Text.CliCancelled));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
        {
            return Error(CommandFailure.Storage(Text.CliStorageFailure));
        }
        catch (Exception)
        {
            return Error(CommandFailure.Failed(command.Verb is Verbs.Status or Verbs.Doctor ? Text.CliUnexpectedError : Text.CliCommandFailed));
        }

        int Error(CommandFailure failure)
        {
            if (command.Json) JsonRenderer.Error(terminal.Output, failure.Code, failure.Message);
            else terminal.Error.WriteLine(OperationOutput.Safe(failure.Message));
            return failure.Exit;
        }
    }
}
