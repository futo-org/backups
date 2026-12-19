using System.Globalization;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed partial class OperationCommand
{
    private OperationReply Schedule(BackupOperations operations)
    {
        if (command.Verb is Verbs.Pause or Verbs.Resume) operations.Pause(command.Verb == Verbs.Pause);
        else if (arguments is [var value])
        {
            operations.SetSchedule(BackupOptions.ParseSchedule(value, clock) ?? throw CommandFailure.Usage(Text.CliInvalidSchedule));
        }

        var state = new ScheduleView(BackupOptions.FormatSchedule(operations.Config.Schedule), operations.Config.SchedulePaused);
        return output.Result(state, Json.Schedule, [state.Paused ? Format(Text.CliSchedulePaused, state.Schedule) : state.Schedule]);
    }

    private async Task<OperationReply> FoldersAsync(BackupOperations operations)
    {
        if (arguments is [Verbs.Add, .. var add]) await operations.AddFoldersAsync(add);
        else if (arguments is [Verbs.Remove, .. var remove]) operations.RemoveFolders(remove);
        return output.Lines([.. operations.Config.Folders]);
    }

    private async Task<OperationReply> ExcludesAsync(BackupOperations operations)
    {
        if (arguments is [Verbs.Add, .. var add]) await operations.AddExclusionsAsync(add);
        else if (arguments is [Verbs.Remove, .. var remove]) operations.RemoveExclusions(remove);
        else if (arguments is [Verbs.Reset]) operations.RestoreExcludes();
        return output.Lines([.. operations.Config.Excludes]);
    }

    private async Task<OperationReply> RetentionAsync(BackupOperations operations)
    {
        if (arguments is [var value])
        {
            var preset = BackupOptions.ParseRetention(value) ?? throw CommandFailure.Usage(Text.CliInvalidRetention);
            await operations.SetRetentionAsync(preset.Retention(), ConfirmAsync);
        }

        var config = operations.Config;
        var current = config.SnapshotRetention;
        var view = new RetentionView(BackupOptions.FormatRetention(current), current.Summary, config.IsWriteOnce);
        return output.Result(view, Json.Retention, [Format(Text.CliRetentionLine, view.Preset, view.Summary)]);

        async Task<bool> ConfirmAsync(SnapshotRetention proposed)
        {
            if (command.Has(Verbs.Yes)) return true;
            terminal.Error.WriteLine(Format(Text.SettingsDeleteMoreBody, proposed.Summary));
            return ui.Interactive && await ui.AgreeAsync(Text.CliRetentionPrompt);
        }
    }

    private async Task<OperationReply> SettingsAsync(BackupOperations operations)
    {
        switch (arguments)
        {
            case [Verbs.Throttle, var rate]:
                await operations.SetThrottleAsync(OperationSyntax.Throttle(rate, command.Value(Verbs.QuietHours)));
                break;
            case [Verbs.UploadConnections, var count]:
                operations.SetUploadConnections(OperationSyntax.Parallelism(count));
                break;
            case [Verbs.ReadConcurrency, var count]:
                operations.SetReadConcurrency(OperationSyntax.Parallelism(count));
                break;
            case [Verbs.DiskSnapshots, var enabled]:
                operations.SetDiskSnapshots(enabled == Verbs.On);
                break;
        }

        var config = operations.Config;
        var view = new SettingsView(config.Throttle.BytesPerSec, config.Throttle.QuietHours, config.UploadConnections,
            config.ReadConcurrency, config.UsesDiskSnapshots);
        return output.Result(view, Json.Settings,
        [
            Format(Text.CliRateLine, view.BytesPerSecond),
            Format(Text.CliQuietLine, view.QuietHours.Length > 0 ? view.QuietHours : Verbs.Off),
            Format(Text.CliConnectionsLine, view.UploadConnections?.ToString(CultureInfo.CurrentCulture) ?? Verbs.Auto),
            Format(Text.CliReadLine, view.ReadConcurrency?.ToString(CultureInfo.CurrentCulture) ?? Verbs.Auto),
            Format(Text.CliDiskLine, OnOff(view.DiskSnapshots)),
        ]);
    }

    private OperationReply Support(BackupOperations operations)
    {
        if (arguments[0] == Verbs.Logs) return output.Lines(operations.SupportLogs());
        var runs = arguments[0] == Verbs.Off ? 0 : OperationSyntax.Count(command.Value(Verbs.Runs), 1, AppModel.MaxSupportRuns, Text.CliSupportCount);
        operations.Support(runs, command.Has(Verbs.Share), command.Has(Verbs.IncludePaths));
        var config = operations.Config;
        var view = new SupportView(config.SupportModeRunsRemaining ?? 0, config.SupportModeShareWithFuto == true, config.SupportModeIncludesPaths == true);
        return output.Result(view, Json.Support,
        [
            Format(Text.CliSupportLine, view.RunsRemaining),
            Format(Text.CliSupportShareLine, OnOff(view.ShareWithFuto)),
            Format(Text.CliSupportPathsLine, OnOff(view.IncludePaths)),
        ]);
    }

    private static string OnOff(bool enabled) => enabled ? Verbs.On : Verbs.Off;
}
