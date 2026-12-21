using System.Text.Json.Serialization;

using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record BackupStatusView(
    [property: JsonPropertyName(Verbs.BackupNameField)] string Name,
    [property: JsonPropertyName(Verbs.Status)] string Status,
    [property: JsonPropertyName(Verbs.Summary)] string Summary,
    [property: JsonPropertyName(Verbs.LastRun)] RunView? LastRun,
    [property: JsonPropertyName(Verbs.NextRun)] DateTimeOffset? NextRun,
    [property: JsonPropertyName(Verbs.Paused)] bool Paused,
    [property: JsonPropertyName(Verbs.Overdue)] bool Overdue,
    [property: JsonPropertyName(Verbs.Activity)] string? Activity,
    [property: JsonPropertyName(Verbs.WaitingFor)] string[] WaitingFor,
    [property: JsonPropertyName(Verbs.Percent)] double? Percent = null,
    [property: JsonPropertyName(Verbs.StoredBytes)] long? StoredBytes = null,
    [property: JsonPropertyName(Verbs.Estimated)] bool? Estimated = null,
    [property: JsonPropertyName(Verbs.SnapshotCount)] int? SnapshotCount = null)
{
    [JsonIgnore]
    public bool Unhealthy => Overdue || Status is Verbs.SignedOut or Verbs.Attention ||
        LastRun?.Status is Verbs.Failed or Verbs.Incomplete;

    public static BackupStatusView From(AppModelInstance instance, DateTimeOffset now, Lazy<MachineState>? machine)
    {
        var model = instance.Model;
        var summary = model.Status;
        var last = model.Config.LastRun is { } run
            ? RunView.Last(run)
            : null;
        var status = !model.HasSession ? Verbs.SignedOut
            : model.Activity is not null ? Verbs.Running
            : summary.Tint == StatusTint.Critical ? Verbs.Attention
            : model.Config.SchedulePaused ? Verbs.Paused
            : last?.Status ?? Verbs.Ready;
        var overdue = !instance.IsBusy && !model.Config.SchedulePaused && model.NextRun is { } next && next < now;
        var waiting = !model.Config.SchedulePaused && model.CanBackUpNow && (model.Retry is null || model.Retry.At <= now) &&
            ScheduledRunDecision.For(model.Config, now, TimeZoneInfo.Local, () => machine?.Value ?? model.Machine) is ScheduledRunDecision.Wait wait
                ? wait.Unmet : [];
        var view = BackupView.From(instance);
        return new(instance.Name, status, summary.Title, last, model.NextRun, model.Config.SchedulePaused, overdue,
            model.Activity is { } phase ? OperationOutput.Phase(phase) : null,
            waiting.Select(condition => condition.TelemetryName).ToArray(),
            OperationProgress.PercentFor(model),
            view.StoredBytes, view.Estimated, view.SnapshotCount);
    }
}

internal static class StatusOutput
{
    public static OperationReply Reply(ITerminal terminal, CommandLine command, StatusResult machine,
        IReadOnlyList<AppModelInstance> instances, DateTimeOffset now, Func<MachineState>? probe = null)
    {
        var name = command.Value(Verbs.Backup);
        var snapshot = probe is null ? null : new Lazy<MachineState>(probe);
        var backups = instances.Where(item => name is null || item.Name == name)
            .Select(item => BackupStatusView.From(item, now, snapshot)).ToArray();
        var result = machine with { Backups = backups };
        var unhealthy = machine.Service != ServiceState.Active || backups.Any(item => item.Unhealthy);
        return new OperationReply(command.Has(Verbs.Check) && unhealthy ? ExitCode.Failed : ExitCode.Done, () =>
        {
            if (command.Json) JsonRenderer.Result(terminal.Output, result, CliJsonContext.Default.Status);
            else HumanRenderer.Status(terminal.Output, result);
            return Task.CompletedTask;
        });
    }
}
