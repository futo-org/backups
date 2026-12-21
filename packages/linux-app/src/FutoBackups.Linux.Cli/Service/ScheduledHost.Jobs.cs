using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Service;

internal sealed partial class ScheduledHost
{
    private sealed class Job(IEnumerable<string> targets) : IDisposable
    {
        private readonly HashSet<string> pending = new(targets, StringComparer.Ordinal);
        public AppModelInstance? CurrentMember { get; private set; }
        public CancellationTokenSource Cancel { get; } = new();
        public TaskCompletionSource Finished { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool IsPending(string name) => !Cancel.IsCancellationRequested && pending.Contains(name);

        public void StartMember(AppModelInstance instance)
        {
            pending.Remove(instance.Name);
            CurrentMember = instance;
        }

        public void Dispose() => Cancel.Dispose();
    }

    private async Task<int> SubmitAsync(BackupSet<AppModelInstance> current, NamedBackups backups, AppModelInstance? instance,
        CommandLine command, CommandTerminal terminal)
    {
        var output = new OperationOutput(terminal, command.Json);
        var detach = command.Has(Verbs.Detach);
        if (command.Verb == Verbs.Run && instance?.Model.Activity is ActivityPhase.Preparing or ActivityPhase.BackingUp
            or ActivityPhase.Finishing or ActivityPhase.Pruning or ActivityPhase.RemovingDiskSnapshot)
        {
            if (detach) return await AcceptedAsync();
            var existing = await backups.Operations(instance).ObserveRunAsync(output.Progress, terminal.Disconnected, followers.Token);
            return await output.Completed(existing, instance.Name).SendAsync();
        }

        var target = detach ? new CommandTerminal(TextWriter.Null, TextWriter.Null, false, false,
            _ => throw new InvalidOperationException(), CancellationToken.None) : terminal;
        var operation = new OperationHost(host, version, target, command);
        var pending = RunAsync();
        if (!detach || pending.IsFaulted || pending.IsCanceled)
        {
            var reply = await pending;
            return await reply.SendAsync();
        }

        _ = ObserveAsync(pending);
        return await AcceptedAsync();

        Task<int> AcceptedAsync() => output.Result(true, CliJsonContext.Default.Verified, [Text.CliJobQueued]).SendAsync();

        async Task<OperationReply> RunAsync()
        {
            using var job = new Job(instance is null ? current.Instances.Select(item => item.Name) : [instance.Name]);
            jobs.Add(job);
            try
            {
                return await current.ExecuteAsync(items => instance is null
                    ? operation.RunAllAsync(backups, items, job.Cancel.Token, job.StartMember)
                    : operation.ExecuteOneAsync(backups, Select(command, items), items, job.Cancel.Token), job.Cancel.Token);
            }
            finally
            {
                jobs.Remove(job);
                job.Finished.TrySetResult();
                wake();
            }
        }
    }

    private static async Task ObserveAsync(Task task) => await task.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);

    private Task<int> CancelAsync(AppModelInstance instance, CommandTerminal terminal, CommandLine command)
    {
        var active = instance.Model.Activity is not null;
        var job = jobs.FirstOrDefault(item => active ? item.CurrentMember == instance : item.IsPending(instance.Name));
        if (job is not null) job.Cancel.Cancel();
        else if (active) instance.Cancel();
        else throw new CommandFailure(ExitCode.NotFound, Verbs.NotFound, Text.CliNoActiveJob);
        return new OperationOutput(terminal, command.Json).Result(true, CliJsonContext.Default.Verified, [Text.CliJobCancelled]).SendAsync();
    }
}
