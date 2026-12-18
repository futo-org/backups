using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Service;

internal sealed partial class ScheduledHost
{
    private async Task<int> ChangeAsync(CommandLine command, CommandTerminal terminal)
    {
        var cancellation = terminal.Disconnected;
        var run = command.Verb == Verbs.BackupField && command.Has(Verbs.RunNow);
        changing = true;
        try
        {
            if (set is not null)
            {
                await set.ExecuteAsync(_ => Task.FromResult(true), cancellation);
                if (usingModel != 0) throw Busy(Text.CliServiceChanging);
                if (command.Verb is Verbs.Login or Verbs.Logout)
                {
                    var ui = new SetupTerminal(terminal, command);
                    var account = new AccountCommand(host, version, terminal, command);
                    var result = await account.ExecuteAsync(cancellation, () => set.ChangeSessionAsync(
                        () => named!.ChangeSignInAsync(command.Verb == Verbs.Logout, ui.Login, cancellation), cancellation));
                    ui.Result(result);
                    return ExitCode.Done;
                }

                await set.ShutDownAsync(interrupted: false);
                set = null;
                named = null;
            }

            try
            {
                if (run)
                {
                    var flags = command.Flags.ToDictionary();
                    flags.Remove(Verbs.RunNow);
                    var quiet = new CommandTerminal(TextWriter.Null, terminal.Error, terminal.Interactive, terminal.StandardInput,
                        kind => terminal.ReadAsync(kind), cancellation);
                    var result = await local(command with { Flags = flags }, quiet);
                    if (result != ExitCode.Done) return result;
                }
                else return await local(command, terminal);
            }
            finally
            {
                if (!stopping) await OpenAsync(CancellationToken.None);
            }
        }
        finally
        {
            changing = false;
            wake();
        }

        var first = new List<string> { Verbs.Run, Verbs.Backup, command.Arguments[1] };
        if (command.Json) first.Add(Verbs.Json);
        return await ExecuteAsync(CommandLine.Parse([.. first]), terminal);
    }
}
