using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Service;

internal delegate Task<int> RunCommand(string[] args, CommandLine command, CommandTerminal terminal);

internal sealed class ServiceRuntime(HostConnector connector, Daemon daemon, HandleCommand local, LaunchProcess? launch = null, Profile? profile = null)
{
    public static ServiceRuntime System(Profile profile, string version, IServiceHost host, HandleCommand local, ITerminal terminal)
    {
        var path = Path.Combine(profile.RuntimeDirectory, "control.sock");
        var clock = TimeProvider.System;
        var server = new ControlServer(path, version, ControlProtocol.PeerUser, clock);
        var client = new ControlClient(path, ControlProtocol.PeerUser, clock);
        var daemon = new Daemon(server, host, TryAcquire, clock, () => new FileInfo("/proc/self/exe").LinkTarget,
            message => Systemd.Notify(Environment.GetEnvironmentVariable("NOTIFY_SOCKET"), message),
            () => terminal.Error.WriteLine(Text.CliControlWaiting));
        return new ServiceRuntime(new HostConnector(client, TryAcquire, clock), daemon, local, ProcessLauncher.StartServiceAsync, profile);

        IDisposable? TryAcquire() => ServicePaths.TryAcquire(profile);
    }

    public Task<int> RunAsync(string[] args, CommandLine command, CommandTerminal terminal) =>
        command.Verb == Verbs.Daemon
            ? daemon.RunAsync(terminal.Disconnected)
            : ProfileCommand.GuardAsync(command, terminal, () => ExecuteAsync(args, command, terminal));

    private async Task<int> ExecuteAsync(string[] args, CommandLine command, CommandTerminal terminal)
    {
        if (profile is not null && LocalCommands.ReadOnly(profile, command)) return await local(command, terminal);
        var absolute = command.Verb is Verbs.Setup or Verbs.SpeedTest ? ResolveFiles(args) : args;
        var code = await connector.ExecuteAsync(absolute, command, terminal, () => local(command, terminal));
        if (code != ExitCode.Done || command.Verb != Verbs.Setup || terminal.Setup is not { } setup) return code;

        var ui = new SetupTerminal(terminal, command);
        if (command.Has(Verbs.StartService) || ui.Interactive && await ui.AgreeAsync(Text.CliEnableServicePrompt, defaultYes: true))
        {
            if (launch is null || await launch(CliConstants.Systemctl, CliConstants.EnableServiceArguments, terminal.Disconnected) is not { ExitCode: 0 })
            {
                throw CommandFailure.Failed(Text.CliEnableFailed);
            }
        }

        if (command.Has(Verbs.RunNow) || ui.Interactive && await ui.AgreeAsync(Text.CliFirstRunPrompt, defaultYes: true))
        {
            var first = new List<string> { Verbs.Run };
            if (setup.Backup is { } name) first.AddRange([Verbs.Backup, name]);
            if (command.Json) first.Add(Verbs.Json);
            if (command.Value(Verbs.Wait) is { } wait) first.AddRange([Verbs.Wait, wait]);
            var run = first.ToArray();
            var parsed = CommandLine.Parse(run);
            return await connector.ExecuteAsync(run, parsed, terminal, () => local(parsed, terminal));
        }

        ui.Result(setup);
        return code;
    }

    private static string[] ResolveFiles(string[] args)
    {
        var copied = (string[])args.Clone();
        for (var index = 0; index < copied.Length; index++)
        {
            var argument = copied[index];
            if (argument == Verbs.EndFlags) break;
            var equals = argument.IndexOf(Verbs.FlagAssignment);
            var flag = equals < 0 ? argument : argument[..equals];
            if (flag is not (Verbs.ImportKey or Verbs.SaveKey or Verbs.Image)) continue;
            var path = equals < 0 ? copied[++index] : argument[(equals + 1)..];
            if ((path == Verbs.StandardInput && flag != Verbs.Image) || Path.IsPathFullyQualified(path)) continue;
            var full = Path.GetFullPath(path);
            copied[index] = equals < 0 ? full : flag + Verbs.FlagAssignment + full;
        }

        return copied;
    }
}
