using System.ComponentModel;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed record OperationProgress(ActivityPhase Phase, double? Percent);

internal sealed record CompletedOperation(RunEntry Run, IReadOnlyList<string> Restored, bool StoppedEarly)
{
    public int Exit => Run.Result switch
    {
        BackupStatus.Cancelled => ExitCode.Cancelled,
        _ when StoppedEarly => ExitCode.Warnings,
        BackupStatus.Complete => ExitCode.Done,
        BackupStatus.Warn => ExitCode.Warnings,
        _ => ExitCode.Failed,
    };
}

internal sealed partial class BackupOperations(AppModel model, LocalFiles files, Func<string, string>? filter = null)
{
    public AppConfig Config => model.Config;

    private string Message(string text) => filter?.Invoke(text) ?? text;
    private RunEntry Result(RunEntry run) => run.Message is null ? run : run with { Message = Message(run.Message) };

    public Task<CompletedOperation> RunAsync(Action<OperationProgress> progress, CancellationToken cancellation)
    {
        RequireSession();
        if (Config.Folders.Count == 0) throw CommandFailure.Failed(Text.ErrorNoFoldersSelected);
        if (!model.CanBackUpNow) throw Busy();
        return TrackAsync(RunKind.Backup, () => model.BackUpNow(), progress, cancellation);
    }

    private async Task<CompletedOperation> TrackAsync(RunKind kind, Action start, Action<OperationProgress> progress, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        var before = Config.Runs;
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        OperationProgress? previous = null;
        model.LastError = null;
        model.PropertyChanged += Observe;
        try
        {
            start();
            using var registration = cancellation.Register(() => model.Post(() =>
            {
                if (!finished.Task.IsCompleted) model.Cancel();
            }));
            if (model.Activity is not null) await finished.Task;
        }
        finally
        {
            model.PropertyChanged -= Observe;
        }

        await model.FlushConfigAsync();
        RequireSession();
        var run = Config.Runs?.FirstOrDefault(candidate => candidate.Kind == kind &&
            before?.Any(existing => ReferenceEquals(existing, candidate)) != true);
        if (run is null)
        {
            throw CommandFailure.Failed(Message(model.LastError ?? model.BusyRefusal ?? Text.CliOperationFailed));
        }

        return kind == RunKind.Backup ? new(Result(run), [], false) : new(Result(run), model.RestoredFolders, model.RestoreStoppedEarly);

        void Observe(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName is not (nameof(AppModel.Activity) or nameof(AppModel.Progress) or nameof(AppModel.Restore))) return;
            if (model.Activity is not { } phase)
            {
                finished.TrySetResult();
                return;
            }

            var fraction = phase switch
            {
                ActivityPhase.BackingUp => model.Progress?.PercentDone,
                ActivityPhase.Restoring => model.Restore?.OverallFraction,
                _ => null,
            };
            var current = new OperationProgress(phase, fraction is { } done && double.IsFinite(done)
                ? Math.Round(Math.Clamp(done, 0, 1) * 100, 1) : null);
            if (current == previous) return;
            previous = current;
            progress(current);
        }
    }

    private void RequireSession()
    {
        if (model.StartupFailure is { } error) throw CommandFailure.Storage(error);
        if (!model.HasSession || !model.SignedIn || Config.RepositoryId is null) throw NotSetUp(Text.CommonNotSignedIn);
        if (model.IsMissingRecoveryKey) throw NotSetUp(Text.ErrorMissingKey);
    }

    private static CommandFailure NotSetUp(string message) => new(ExitCode.NotSetUp, Verbs.NotSetUp, message);
    private static CommandFailure Busy() => new(ExitCode.Busy, Verbs.Busy, Text.ErrorOperationRunning);
    private static CommandFailure Missing(string message) => new(ExitCode.NotFound, Verbs.NotFound, message);
}
