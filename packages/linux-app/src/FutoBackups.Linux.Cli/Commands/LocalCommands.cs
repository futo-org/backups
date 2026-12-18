using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class LocalCommands(MachineDiagnostics diagnostics, AccountHost host, string version)
{
    public async Task<int> ExecuteAsync(CommandLine command, CommandTerminal terminal)
    {
        if (command.Verb == Verbs.Doctor)
        {
            var result = await diagnostics.DoctorAsync(terminal.Disconnected);
            if (command.Json) JsonRenderer.Result(terminal.Output, result, CliJsonContext.Default.Doctor);
            else HumanRenderer.Doctor(terminal.Output, result);
            return result.Checks.Any(check => check.Status == Verbs.Failed) ? ExitCode.Failed : ExitCode.Done;
        }

        StatusResult? status = null;
        if (command.Verb == Verbs.Status)
        {
            status = await diagnostics.StatusAsync(terminal.Disconnected);
            if (!status.SetUp)
            {
                if (command.Json) JsonRenderer.Result(terminal.Output, status, CliJsonContext.Default.Status);
                else HumanRenderer.Status(terminal.Output, status);
                return ExitCode.NotSetUp;
            }
        }

        return await new ProfileCommand(host, version, terminal, command).RunAsync(status);
    }

    public Task<int> RunOnceAsync(string[] args, CommandLine command, CommandTerminal terminal) =>
        Task.Run(() => Dispatcher.Run(() => ProfileCommand.GuardAsync(command, terminal, async () =>
        {
            if (ReadOnly(host.Profile, command)) return await ExecuteAsync(command, terminal);
            using var held = await ProfileLock.AcquireAsync(host.Profile, command.Value(Verbs.Wait), host.Clock,
                new SetupTerminal(terminal, command).Waiting, terminal.Disconnected);
            var exit = await ExecuteAsync(command, terminal);
            if (terminal.Setup is { } setup) new SetupTerminal(terminal, command).Result(setup);
            return exit;
        })), CancellationToken.None);

    public static bool ReadOnly(Profile profile, CommandLine command) =>
        command.Verb is Verbs.Doctor or Verbs.Status && !command.Has(Verbs.Follow)
            && !PrivateStorage.Exists(profile.StateDirectory, directory: true);
}
