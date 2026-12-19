using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Ipc;

internal sealed class HostConnector(ControlClient client, Func<IDisposable?> tryAcquire, TimeProvider clock)
{
    public async Task<int> ExecuteAsync(string[] args, CommandLine command, CommandTerminal terminal, Func<Task<int>> local)
    {
        var wait = command.Flags.TryGetValue(Verbs.Wait, out var values)
            ? TimeSpan.FromSeconds(double.Parse(values[^1], CultureInfo.InvariantCulture))
            : TimeSpan.FromSeconds(30);
        var start = clock.GetTimestamp();
        var announced = false;
        while (true)
        {
            terminal.Disconnected.ThrowIfCancellationRequested();
            if (await client.TryExecuteAsync(args, terminal) is { } exit) return exit;
            terminal.Disconnected.ThrowIfCancellationRequested();
            using var held = tryAcquire();
            if (held is not null) return await local();
            var left = wait - clock.GetElapsedTime(start);
            if (left <= TimeSpan.Zero)
            {
                if (command.Json) JsonRenderer.Error(terminal.Output, Verbs.ControlBusy, Text.CliControlBusy);
                else terminal.Error.WriteLine(Text.CliControlBusy);
                return ExitCode.Busy;
            }

            if (!announced) terminal.Error.WriteLine(Text.CliControlWaiting);
            announced = true;
            await Task.Delay(left < CliConstants.LockPoll ? left : CliConstants.LockPoll, clock, terminal.Disconnected);
        }
    }
}
