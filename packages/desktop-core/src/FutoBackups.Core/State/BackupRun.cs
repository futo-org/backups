using System.Globalization;

using FutoBackups.Core.Strings;

namespace FutoBackups.Core.State;

public sealed record DestinationRun(BackupDestination Destination, RunRecord Record);

public sealed record BackupRun(IReadOnlyList<DestinationRun> Destinations)
{
    public BackupStatus Status => BackupStatuses.Worst(Destinations.Select(run => run.Record.Status));

    public BackupDestination? FailedWhileOthersSucceeded =>
        Destinations.Count > 1 && Status == BackupStatus.Failed && Destinations.Any(run => run.Record.Status is BackupStatus.Complete or BackupStatus.Warn)
            ? Destinations.First(run => run.Record.Status == BackupStatus.Failed).Destination
            : null;

    public RunRecord? For(BackupDestination destination) => Destinations.FirstOrDefault(run => run.Destination == destination)?.Record;

    public RunRecord Combined
    {
        get
        {
            if (Destinations.Count == 1) return Destinations[0].Record;
            var worst = Destinations.OrderByDescending(run => BackupStatuses.Severity(run.Record.Status)).First().Record;
            var problems = Destinations
                .Where(run => run.Record is { Status: BackupStatus.Failed or BackupStatus.Warn or BackupStatus.Complete, Message.Length: > 0 })
                .Select(run => string.Format(CultureInfo.CurrentCulture, Text.DestinationLabelled, run.Destination.Title(), run.Record.Message))
                .ToList();
            return worst with
            {
                StartedAt = Destinations.Min(run => run.Record.StartedAt),
                FinishedAt = Destinations.Max(run => run.Record.FinishedAt),
                Status = Status,
                Message = problems.Count == 0 ? null : string.Join("\n", problems),
                CloudOnlySkipped = Destinations.Select(run => run.Record.CloudOnlySkipped).OfType<CloudOnlySkip>().FirstOrDefault(),
            };
        }
    }
}

public static class BackupStatuses
{
    public static int Severity(BackupStatus status) => status switch
    {
        BackupStatus.Failed => 4,
        BackupStatus.Warn => 3,
        BackupStatus.Incomplete or BackupStatus.Cancelled or BackupStatus.Skipped => 2,
        _ => 1,
    };

    public static BackupStatus Worst(IEnumerable<BackupStatus> statuses) =>
        statuses.DefaultIfEmpty(BackupStatus.Complete).MaxBy(Severity);
}
