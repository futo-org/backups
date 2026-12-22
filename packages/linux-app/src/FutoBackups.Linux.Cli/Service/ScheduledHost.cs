using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Cli.Service;

internal sealed partial class ScheduledHost(AccountHost host, string version, Func<CancellationToken, Task<StatusResult>> status,
    HandleCommand local, Func<Action<Action>, MachineHost?> machineFactory) : IServiceHost, IDisposable
{
    private readonly CancellationTokenSource followers = new();
    private readonly List<Job> jobs = [];
    private MachineHost? machine;
    private BackupSet<AppModelInstance>? set;
    private NamedBackups? named;
    private Action wake = () => { };
    private bool hasEngine;
    private bool stopping;
    private bool changing;
    private int usingModel;

    public bool IsIdle => !changing && usingModel == 0 && jobs.Count == 0 && set?.IsBusy != true;

    public async Task StartAsync(Action wake, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        this.wake = wake;
        var dispatcher = SynchronizationContext.Current!;
        machine = machineFactory(action => dispatcher.Post(_ => action(), null));
        if (machine is not null)
        {
            machine.MachineChanged += wake;
            machine.StartReportingMachineChanges();
        }

        await OpenAsync(cancellation);
    }

    private async Task OpenAsync(CancellationToken cancellation)
    {
        var state = ProfileState.Load(host.Profile);
        if (state.Machine is null) return;
        (named, _, hasEngine) = OperationHost.Open(host, version, state, machine);
        set = named.CreateSet(only: null, scheduled: true, wake);
        await set.StartAsync(cancellation);
    }

    public void Tick(bool allowScheduled, bool refreshMachine)
    {
        if (!allowScheduled) followers.Cancel();
        if (stopping || changing || !allowScheduled) return;
        if (refreshMachine) machine?.RefreshForSchedule();
        if (hasEngine) set?.Tick();
    }

    public async Task ShutDownAsync(bool interrupted)
    {
        stopping = true;
        followers.Cancel();
        try
        {
            if (set is not null) await set.ShutDownAsync(interrupted);
            await Task.WhenAll(jobs.Select(job => job.Finished.Task));
        }
        finally
        {
            if (machine is not null)
            {
                machine.MachineChanged -= wake;
                machine.Dispose();
            }

            Dispose();
        }
    }

    public void Dispose() => followers.Dispose();

    public Task<int> HandleAsync(CommandLine command, CommandTerminal terminal) =>
        ProfileCommand.GuardAsync(command, terminal, () => ExecuteAsync(command, terminal));

    private async Task<int> ExecuteAsync(CommandLine command, CommandTerminal terminal)
    {
        terminal.Disconnected.ThrowIfCancellationRequested();
        if (stopping || followers.IsCancellationRequested) throw Busy(Text.CliServiceClosing);
        if (command.Verb == Verbs.Doctor) return await local(command, terminal);
        if (command.Verb == Verbs.Status) return await StatusAsync(command, terminal);
        if (changing && command.Verb != Verbs.Cancel) throw Busy(Text.CliServiceChanging);
        if (command.Verb is Verbs.Login or Verbs.Logout or Verbs.Setup || Verbs.IsLifecycle(command.Verb, command.Arguments) ||
            command.Verb == Verbs.BackupField && command.Arguments is [Verbs.Add, _])
        {
            return await ChangeAsync(command, terminal);
        }

        if (set is null || named is null) throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Text.CliSetupFirst);
        usingModel++;
        try
        {
            await set.SessionSettled.WaitAsync(terminal.Disconnected);
            var operation = new OperationHost(host, version, terminal, command);
            if (command.Verb is Verbs.Backups or Verbs.BackupField)
            {
                var list = await operation.ListAsync(set.Instances, terminal.Disconnected);
                return await list.SendAsync();
            }
            var instance = command.Has(Verbs.All) ? null : Select(command, set.Instances, operation.ChangesMachine || command.Verb is Verbs.Key or Verbs.SpeedTest);
            if (command.Verb == Verbs.Cancel) return await CancelAsync(instance!, terminal, command);
            if (!hasEngine) throw CommandFailure.Failed(Text.CliMissingHelpers);
            if (command.Verb is Verbs.Run or Verbs.Restore)
            {
                return await SubmitAsync(set, named, instance, command, terminal);
            }

            var reply = await operation.ExecuteOneAsync(named, instance!, set.Instances, terminal.Disconnected);
            return await reply.SendAsync();
        }
        finally
        {
            usingModel--;
        }
    }

    private async Task<int> StatusAsync(CommandLine command, CommandTerminal terminal)
    {
        if (changing && set is null) throw Busy(Text.CliServiceChanging);
        if (set is null) return await local(command, terminal);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(followers.Token, terminal.Disconnected);
        var machineStatus = await status(stop.Token);
        do
        {
            if (set is null) throw Busy(Text.CliServiceChanging);
            await set.SessionSettled.WaitAsync(stop.Token);
            if (command.Has(Verbs.Backup)) _ = Select(command, set.Instances);
            var reply = StatusOutput.Reply(terminal, command, machineStatus, set.Instances, host.Clock.GetUtcNow(), machine is null ? host.StatusProbe : machine.Machine);
            await reply.WriteAsync();
            if (!command.Has(Verbs.Follow)) return reply.Exit;
            await Task.Delay(TimeSpan.FromSeconds(1), host.Clock, stop.Token);
        }
        while (!stop.IsCancellationRequested);
        return ExitCode.Cancelled;
    }

    private static AppModelInstance Select(CommandLine command, IReadOnlyList<AppModelInstance> instances, bool machineWide = false)
    {
        var name = command.Value(Verbs.Backup);
        if (name is null && instances.Count > 1 && !machineWide) throw CommandFailure.Usage(Text.CliSelectBackup);
        if (name is not null && (command.Values(Verbs.Backup).Count != 1 || !BackupOptions.ValidName(name)))
        {
            throw CommandFailure.Usage(Text.CliInvalidName);
        }

        return instances.FirstOrDefault(instance => name is null || string.Equals(instance.Name, name, StringComparison.OrdinalIgnoreCase))
            ?? throw new CommandFailure(ExitCode.NotFound, Verbs.NotFound, Text.CliBackupNotFound);
    }

    private static CommandFailure Busy(string message) => new(ExitCode.Busy, Verbs.Busy, message);
}
