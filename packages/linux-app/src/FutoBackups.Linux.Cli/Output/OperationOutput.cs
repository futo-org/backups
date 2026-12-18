using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal sealed record OperationReply(int Exit, Action Write);

internal sealed class OperationOutput(ITerminal terminal, bool json)
{
    public OperationReply Result<T>(T value, JsonTypeInfo<ResultDocument<T>> type, IEnumerable<string> lines, int exit = ExitCode.Done) =>
        new(exit, () =>
        {
            if (json) JsonRenderer.Result(terminal.Output, value, type);
            else foreach (var line in lines) terminal.Output.WriteLine(Safe(line));
        });

    public OperationReply Lines(string[] lines) => Result(lines, CliJsonContext.Default.Lines, lines);

    public OperationReply Completed(CompletedOperation completed)
    {
        var restore = completed.Run.Kind == RunKind.Restore;
        var view = RunView.From(completed.Run, restore ? [.. completed.Restored] : null, restore ? completed.StoppedEarly : null);
        return Result(view, CliJsonContext.Default.Run, RunLines(view).Concat(completed.Restored), completed.Exit);
    }

    public static IEnumerable<string> RunLines(RunView run)
    {
        yield return Format(Text.CliRunLine, run.StartedAt, run.Kind, run.Status);
        if (run.Message is not null) yield return run.Message;
    }

    public void Progress(OperationProgress progress)
    {
        var phase = progress.Phase switch
        {
            ActivityPhase.Preparing => Verbs.Preparing,
            ActivityPhase.BackingUp => Verbs.BackingUp,
            ActivityPhase.Finishing => Verbs.Finishing,
            ActivityPhase.RemovingDiskSnapshot => Verbs.RemovingDiskSnapshot,
            ActivityPhase.Pruning => Verbs.Pruning,
            ActivityPhase.Restoring => Verbs.Restoring,
            _ => Verbs.Unknown,
        };
        try
        {
            if (json)
            {
                var item = new ProgressEvent(Verbs.Progress, phase, progress.Percent);
                terminal.Output.WriteLine(JsonSerializer.Serialize(item, CliJsonContext.Default.ProgressEvent));
                terminal.Output.Flush();
            }
            else
            {
                terminal.Error.WriteLine(progress.Percent is { } percent ? Format(Text.CliProgressPercent, phase, percent) : phase);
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
