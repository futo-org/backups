using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record OperationReply(int Exit, Func<Task> WriteAsync)
{
    public async Task<int> SendAsync()
    {
        await WriteAsync();
        return Exit;
    }
}

internal sealed class OperationOutput(ITerminal terminal, bool json)
{
    public OperationReply Result<T>(T value, JsonTypeInfo<ResultDocument<T>> type, IEnumerable<string> lines, int exit = ExitCode.Done) =>
        new(exit, async () =>
        {
            if (json) await terminal.Output.WriteLineAsync(JsonRenderer.Serialize(value, type));
            else foreach (var line in lines) await terminal.Output.WriteLineAsync(Safe(line));
        });

    public OperationReply Lines(string[] lines) => Result(lines, CliJsonContext.Default.Lines, lines);

    public OperationReply Completed(CompletedOperation completed, string name)
    {
        var restore = completed.Run.Kind == RunKind.Restore;
        var view = RunView.From(completed.Run, restore ? [.. completed.Restored] : null, restore ? completed.StoppedEarly : null, name);
        return Result(view, CliJsonContext.Default.Run, RunLines(view).Concat(completed.Restored), completed.Exit);
    }

    public static IEnumerable<string> RunLines(RunView run)
    {
        yield return Format(Text.CliRunLine, Timestamp(run.FinishedAt), run.Backup ?? string.Empty, run.Kind, run.Status);
        if (Source(run.ReadMode) is { } source) yield return source;
        if (run.Message is not null) yield return run.Message;
    }

    public static string Timestamp(DateTimeOffset value) => value.ToLocalTime().ToString(Text.CliRunTimestamp, CultureInfo.InvariantCulture);

    public static string? Source(BackupReadMode? mode) => mode switch
    {
        BackupReadMode.Live => Text.CliSourceLive,
        BackupReadMode.Snapshots => Text.CliSourceSnapshots,
        BackupReadMode.Mixed => Text.CliSourceMixed,
        BackupReadMode.HelperMissing => Text.CliSourceMissing,
        BackupReadMode.Disabled => Text.CliSourceDisabled,
        _ => null,
    };

    public void Progress(OperationProgress progress) => Progress(progress, null);

    public static string Phase(ActivityPhase phase) => phase switch
    {
        ActivityPhase.Preparing => Verbs.Preparing,
        ActivityPhase.BackingUp => Verbs.BackingUp,
        ActivityPhase.Finishing => Verbs.Finishing,
        ActivityPhase.RemovingDiskSnapshot => Verbs.RemovingDiskSnapshot,
        ActivityPhase.Pruning => Verbs.Pruning,
        ActivityPhase.Restoring => Verbs.Restoring,
        _ => Verbs.Unknown,
    };

    public void Progress(OperationProgress progress, string? name)
    {
        var phase = Phase(progress.Phase);
        try
        {
            if (json)
            {
                var item = new ProgressEvent(Verbs.Progress, phase, progress.Percent, name);
                terminal.Output.WriteLine(JsonSerializer.Serialize(item, CliJsonContext.Default.ProgressEvent));
                terminal.Output.Flush();
            }
            else
            {
                var line = progress.Percent is { } percent ? Format(Text.CliProgressPercent, phase, percent) : phase;
                terminal.Error.WriteLine(name is null ? line : Format(Text.CliRunNamed, name, line));
            }
        }
        catch (IOException)
        {
        }
    }

    public static string Safe(string line) => line.Any(char.IsControl)
        ? string.Concat(line.Select(c => char.IsControl(c) ? '\uFFFD' : c)) : line;

    public static string Format(string message, params object[] values) => string.Format(CultureInfo.CurrentCulture, message, values);
}
