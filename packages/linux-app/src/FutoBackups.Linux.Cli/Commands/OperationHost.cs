using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class OperationHost(AccountHost host, string version, ITerminal terminal, CommandLine command)
{
    private readonly OperationOutput output = new(terminal, command.Json);

    public async Task<OperationReply> RunAsync(CancellationToken cancellation, StatusResult? status = null)
    {
        var profile = host.Profile;
        var ui = new SetupTerminal(terminal, command);
        var state = ProfileState.Load(profile);
        if (state.Machine is not { } machine)
        {
            throw new CommandFailure(ExitCode.NotSetUp, Verbs.NotSetUp, Format(Text.CliStatusSetupHint, Verbs.Executable, Verbs.Setup));
        }

        var list = command.Verb == Verbs.Backups || command.Verb == Verbs.BackupField && command.Arguments is [Verbs.BackupList];
        var add = command.Verb == Verbs.BackupField && command.Arguments is [Verbs.Add, _];
        var machineChange = ChangesMachine;
        var name = command.Value(Verbs.Backup);
        if (name is null && (machineChange || command.Verb is Verbs.Key or Verbs.SpeedTest)) name = state.Name;
        if (status is null && !list && !add && !command.Has(Verbs.All)) name = state.Select(name).Name;

        if (status is not null && name is not null)
        {
            if (command.Values(Verbs.Backup).Count != 1 || !BackupOptions.ValidName(name)) throw CommandFailure.Usage(Text.CliInvalidName);
            name = state.Select(name).Name;
        }

        var (named, platform, hasEngine) = Open(host, version, state);
        if (!hasEngine && !list && status is null) throw CommandFailure.Failed(Text.CliMissingHelpers);
        if (add)
        {
            var plan = new BackupPlan(command, profile, host.Clock, ui);
            plan.Validate();
            var defaults = AppConfig.Defaults(machine.Host, platform.Home, platform.Desktop) with
            {
                Schedule = ServerDefaults.SpreadSchedule(host.Random),
            };
            (name, var config) = await plan.ChooseAsync(machine.Overlay(defaults), command.Arguments[1]);
            var added = await named.AddAsync(name, command.Value(Verbs.Existing), config, plan.Excludes, cancellation);
            if (!command.Has(Verbs.RunNow))
            {
                return output.Result(BackupView.From(name, added.Config), CliJsonContext.Default.AddedBackup, [Format(Text.CliBackupAdded, name)]);
            }
        }

        await using var set = named.CreateSet(machineChange ? null : name, scheduled: false);
        await set.StartAsync(cancellation);
        if (status is not null) return StatusOutput.Reply(terminal, command, status, set.Instances, host.Clock.GetUtcNow(), host.StatusProbe);
        if (list) return await ListAsync(set.Instances, cancellation);
        return await set.ExecuteAsync(async instances =>
        {
            if (command.Has(Verbs.All)) return await RunAllAsync(named, instances, cancellation);
            var instance = instances.Single(item => item.Name == name);
            return await ExecuteOneAsync(named, instance, instances, cancellation, add);
        }, cancellation);
    }

    public static (NamedBackups Named, InstancePlatform Platform, bool HasEngine) Open(
        AccountHost host, string version, ProfileState state, Platform.MachineHost? system = null)
    {
        var machine = state.Machine ?? throw new InvalidDataException();
        var profile = host.Profile;
        if (machine.ServerUrl != AppConfig.ProductionServerUrl && !host.AllowServerSelection) throw CommandFailure.Usage(Text.CliServerDisabled);
        var secrets = profile.OpenSecrets();
        var token = secrets.Get(SecretKey.AccessToken);
        var key = secrets.Get(SecretKey.MasterKey);
        if ((token is not null && string.IsNullOrWhiteSpace(token)) || secrets.Get(SecretKey.PendingKeyRotation) is not null ||
            key is not null && !RepositoryKeys.IsValidMasterKey(key)) throw new InvalidDataException();

        var platform = new InstancePlatform(profile, machine.Host, version, host.AllowServerSelection, SynchronizationContext.Current!);
        if (system is not null)
        {
            platform.ReadMachine = system.Machine;
            platform.InhibitSleep = system.KeepAwake;
        }

        var services = host.Build(profile, platform, secrets);
        return (new NamedBackups(profile, state, platform, secrets, services), platform, services.Engine is not null);
    }

    public async Task<OperationReply> ExecuteOneAsync(NamedBackups named, AppModelInstance instance,
        IReadOnlyList<AppModelInstance> instances, CancellationToken cancellation, bool add = false)
    {
        var machine = MachineSettings.From(instance.Config);
        var operations = named.Operations(instance);
        var request = new OperationCommand(terminal, command, host.Profile, host.Clock, instance.Name);
        var reply = add ? output.Completed(await operations.RunAsync(output.Progress, cancellation), instance.Name)
            : await request.ExecuteAsync(operations, cancellation);
        await instance.FlushAsync();
        if (ChangesMachine && MachineSettings.From(instance.Config) != machine) await named.SyncMachineAsync(instance, instances);
        return reply;
    }

    public bool ChangesMachine => command.Verb == Verbs.Settings && command.Arguments is
        [Verbs.Throttle or Verbs.UploadConnections or Verbs.ReadConcurrency, _];

    public async Task<OperationReply> ListAsync(IReadOnlyList<AppModelInstance> instances, CancellationToken cancellation)
    {
        try
        {
            await Task.WhenAll(instances.Select(item => item.Model.StorageRefresh))
                .WaitAsync(TimeSpan.FromSeconds(2), host.Clock, cancellation);
        }
        catch (TimeoutException)
        {
        }

        var views = instances.Select(BackupView.From).ToArray();
        return output.Result(views, CliJsonContext.Default.Backups, views.SelectMany(HumanRenderer.BackupLines));
    }

    public async Task<OperationReply> RunAllAsync(NamedBackups named, IReadOnlyList<AppModelInstance> instances, CancellationToken cancellation,
        Action<AppModelInstance>? starting = null)
    {
        var results = new List<NamedRun>();
        var lines = new List<string>();
        var exit = ExitCode.Done;
        foreach (var instance in instances)
        {
            try
            {
                cancellation.ThrowIfCancellationRequested();
                starting?.Invoke(instance);
                var completed = await named.Operations(instance).RunAsync(progress => output.Progress(progress, instance.Name), cancellation);
                await instance.FlushAsync();
                var view = RunView.From(completed.Run, name: instance.Name);
                results.Add(new NamedRun(instance.Name, view, null));
                lines.AddRange(RunLines(view));
                if (completed.Exit == ExitCode.Cancelled)
                {
                    exit = ExitCode.Cancelled;
                    break;
                }

                if (completed.Exit == ExitCode.Failed || exit == ExitCode.Done) exit = completed.Exit;
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested && results.Count > 0)
            {
                exit = ExitCode.Cancelled;
                break;
            }
            catch (CommandFailure failure)
            {
                results.Add(new NamedRun(instance.Name, null, new ErrorResult(failure.Code, failure.Message)));
                lines.Add(Format(Text.CliRunNamed, instance.Name, failure.Message));
                exit = ExitCode.Failed;
            }

            if (instances.Any(item => item.SessionExpired)) break;
        }

        return output.Result(results.ToArray(), CliJsonContext.Default.NamedRuns, lines, exit);
    }
}
