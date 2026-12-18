using FutoBackups.Core.State;

namespace FutoBackups.Core.Support;

public sealed record DiagnosticContext(
    string AppVersion, IReadOnlyList<string> Folders, bool UsesDiskSnapshots, DateTimeOffset? SnapshotNoticeAcknowledgedAt, RunRecord? LastRun, string? LastError)
{
    public PathRedactor? PathRedactor { get; init; }
}

public interface IDiagnosticReport
{
    Task<IReadOnlyList<string>> CollectAsync(DiagnosticContext context, CancellationToken cancellation);
}

internal static class DiagnosticReport
{
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(8);

    public static async Task<IReadOnlyList<string>> CollectAsync(IDiagnosticReport provider, DiagnosticContext context, CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(Deadline);
        var token = deadline.Token;
        var collecting = Task.Run(async () =>
        {
            var lines = await provider.CollectAsync(context, token).ConfigureAwait(false);
            if (context.PathRedactor is not { } redactor) return lines;
            var redacted = new List<string>(lines.Count);
            foreach (var line in lines)
            {
                token.ThrowIfCancellationRequested();
                redacted.Add(redactor.Redact(line));
            }

            return redacted;
        }, CancellationToken.None);
        _ = collecting.ContinueWith(static faulted => faulted.Exception, CancellationToken.None,
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        try
        {
            return await collecting.WaitAsync(token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            return ["Diagnostic report timed out."];
        }
        catch (Exception) when (!cancellation.IsCancellationRequested)
        {
            return ["Diagnostic report unavailable."];
        }
    }
}
