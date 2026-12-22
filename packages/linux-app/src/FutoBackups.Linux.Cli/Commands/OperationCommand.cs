using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.ResticWrapper;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed partial class OperationCommand(ITerminal terminal, CommandLine command, Profile profile, TimeProvider clock, string backupName)
{
    private readonly SetupTerminal ui = new(terminal, command);
    private readonly OperationOutput output = new(terminal, command.Json);
    private readonly string[] arguments = command.Arguments;
    private static CliJsonContext Json => CliJsonContext.Default;

    public Task<OperationReply> ExecuteAsync(BackupOperations operations, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        return command.Verb switch
        {
            Verbs.Run or Verbs.Restore => RunAsync(operations, cancellation),
            Verbs.Snapshots => SnapshotsAsync(operations, cancellation),
            Verbs.List => ListAsync(operations, cancellation),
            Verbs.History => Task.FromResult(History(operations)),
            Verbs.Schedule or Verbs.Pause or Verbs.Resume => Task.FromResult(Schedule(operations)),
            Verbs.Folders => FoldersAsync(operations),
            Verbs.Excludes => ExcludesAsync(operations),
            Verbs.RetentionCommand => RetentionAsync(operations),
            Verbs.SpeedTest => SpeedTestAsync(operations, cancellation),
            Verbs.Support => Task.FromResult(Support(operations)),
            Verbs.Settings => SettingsAsync(operations),
            Verbs.Key => KeyAsync(operations),
            _ => throw CommandFailure.Usage(Text.CliOperationUsage),
        };
    }

    private async Task<OperationReply> RunAsync(BackupOperations operations, CancellationToken cancellation)
    {
        var result = command.Verb == Verbs.Run ? await operations.RunAsync(output.Progress, cancellation)
            : await operations.RestoreAsync(arguments[0], command.Value(Verbs.Target)!, command.Values(Verbs.PathOption), output.Progress, cancellation);
        return output.Completed(result, backupName);
    }

    private async Task<OperationReply> SnapshotsAsync(BackupOperations operations, CancellationToken cancellation)
    {
        var snapshots = await operations.SnapshotsAsync(cancellation);
        var views = snapshots.OrderByDescending(item => item.Time).Select(item =>
            new SnapshotView(item.Id, item.Time, item.Hostname, [.. item.Paths], item.TotalBytesProcessed)).ToArray();
        return output.Result(views, Json.Snapshots, views.Select(item =>
            Format(Text.CliSnapshotLine, item.Id, item.Time, item.Host, string.Join(' ', item.Paths))));
    }

    private async Task<OperationReply> ListAsync(BackupOperations operations, CancellationToken cancellation)
    {
        var entries = await operations.ListAsync(arguments[0], arguments.ElementAtOrDefault(1), cancellation);
        var views = entries.Select(entry => new EntryView(entry.Path, entry.Kind switch
        {
            ResticNodeKind.Directory => Verbs.Directory,
            ResticNodeKind.File => Verbs.File,
            ResticNodeKind.Symlink => Verbs.Symlink,
            _ => Verbs.Other,
        }, entry.Size, entry.Modified)).ToArray();
        return output.Result(views, Json.Entries, views.Select(item => Format(Text.CliEntryLine, item.Kind, item.Path)));
    }

    private OperationReply History(BackupOperations operations)
    {
        var count = OperationSyntax.Count(command.Value(Verbs.Limit), 20, RunHistory.Limit, Text.CliBadHistoryLimit);
        var views = operations.History(count).Select(run => RunView.From(run, name: backupName)).ToArray();
        return output.Result(views, Json.History, views.SelectMany(RunLines));
    }

    private async Task<OperationReply> KeyAsync(BackupOperations operations)
    {
        if (arguments[0] == Verbs.Verify)
        {
            if (!ui.Interactive) throw CommandFailure.Input(Text.CliVerifyInteractive);
            await operations.VerifyKeyAsync(await ui.HiddenAsync(Text.CliEnterKey));
            return output.Result(true, Json.Verified, [Text.CliKeyVerified]);
        }

        if (command.Json) throw CommandFailure.Input(Text.CliKeyHidden);
        terminal.Error.WriteLine(Format(Text.CliKeyVisibleToRoot, profile.SecretsFile));
        if (!command.Has(Verbs.Yes) && (!ui.Interactive || !await ui.AgreeAsync(Text.CliShowKeyPrompt)))
        {
            throw CommandFailure.Input(Text.CliKeyHidden);
        }

        var key = await operations.RevealKeyAsync();
        return new(ExitCode.Done, async () =>
        {
            foreach (var line in RepositoryKeys.DisplayLines(key)) await terminal.Output.WriteLineAsync(line);
        });
    }
}
