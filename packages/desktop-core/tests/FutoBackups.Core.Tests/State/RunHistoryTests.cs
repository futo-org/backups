using System.Globalization;
using System.Text.Json;

using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.State;

public class RunHistoryTests
{
    private static readonly DateTimeOffset Noon = DateTimeOffset.Parse("2026-11-25T12:00:00Z", CultureInfo.InvariantCulture);

    private static RunEntry Run(int minutesAgo, BackupStatus status, RunKind kind = RunKind.Backup, string? message = null) =>
        new(kind, status, Noon.AddMinutes(-minutesAgo), Noon.AddMinutes(-minutesAgo + 3), message);

    [Fact]
    public void RunsAreKeptNewestFirstAndCappedAtTheLimit()
    {
        IReadOnlyList<RunEntry> runs = [];
        for (var index = RunHistory.Limit + 5; index > 0; index--) runs = RunHistory.Adding(runs, Run(index, BackupStatus.Complete));
        runs = RunHistory.Adding(runs, Run(500, BackupStatus.Failed));

        Assert.Equal(RunHistory.Limit, runs.Count);
        Assert.Equal(Noon.AddMinutes(-1), runs[0].StartedAt);
        Assert.DoesNotContain(runs, run => run.Status == BackupStatus.Failed);
    }

    [Fact]
    public void FilteringByResultIncludesCancelledAndInterruptedRuns()
    {
        IReadOnlyList<RunEntry> runs = [Run(1, BackupStatus.Complete), Run(2, BackupStatus.Cancelled), Run(3, BackupStatus.Incomplete), Run(4, BackupStatus.Complete, RunKind.Restore)];

        Assert.Single(RunHistory.Filtered(runs, BackupStatus.Cancelled, ""));
        Assert.Equal("Backup interrupted", Assert.Single(RunHistory.Filtered(runs, BackupStatus.Incomplete, "")).Title);
        Assert.Equal(4, RunHistory.Filtered(runs, null, "").Count);
    }

    [Fact]
    public void SearchMatchesTheTitleAndTheMessage()
    {
        IReadOnlyList<RunEntry> runs = [Run(1, BackupStatus.Failed, message: "Could not connect to futo.cloud."), Run(2, BackupStatus.Complete, RunKind.Restore)];

        Assert.Equal(BackupStatus.Failed, Assert.Single(RunHistory.Filtered(runs, null, "CONNECT")).Status);
        Assert.Equal(RunKind.Restore, Assert.Single(RunHistory.Filtered(runs, null, "restore")).Kind);
    }

    [Fact]
    public void ACleanUpIsListedAsItsOwnRunJustAboveTheBackupItFollowed()
    {
        var backup = Run(10, BackupStatus.Complete) with { CleanUp = new CleanUpOutcome(BackupStatus.Complete, Noon.AddMinutes(-8), Noon.AddMinutes(-7).AddSeconds(-18)) };
        IReadOnlyList<RunEntry> runs = [Run(1, BackupStatus.Complete), backup, Run(20, BackupStatus.Complete)];

        var listed = RunHistory.FilteredActivity(runs, null, "");

        Assert.Equal(["Backup complete", "Clean-up complete", "Backup complete", "Backup complete"], listed.Select(pair => pair.Run.Title));
        Assert.Same(backup.CleanUp, listed[1].Run);
        Assert.Same(backup, listed[2].Run);
        Assert.Equal(TimeSpan.FromSeconds(42), listed[1].Run.Duration);
    }

    [Fact]
    public void ACleanUpRowIsPairedWithTheBackupItFollowed()
    {
        var cleanUp = new CleanUpOutcome(BackupStatus.Failed, Noon.AddMinutes(-8), Noon.AddMinutes(-7));
        var backup = Run(10, BackupStatus.Complete) with { CleanUp = cleanUp };

        var (row, entry) = Assert.Single(RunHistory.FilteredActivity([Run(1, BackupStatus.Complete), backup], BackupStatus.Failed, ""));

        Assert.Same(cleanUp, row);
        Assert.Same(backup, entry);
    }

    [Fact]
    public void AFailedCleanUpIsFiledUnderFailedAndItsBackupHasAWarning()
    {
        const string couldNotDelete = "Could not delete old snapshots: Fatal: repository is locked";
        var record = new RunRecord { StartedAt = Noon.AddMinutes(-10), FinishedAt = Noon.AddMinutes(-7), Status = BackupStatus.Complete, Message = couldNotDelete, CleanUp = new CleanUpOutcome(BackupStatus.Failed, Noon.AddMinutes(-8), Noon.AddMinutes(-7), couldNotDelete) };
        IReadOnlyList<RunEntry> runs = [RunEntry.FromBackup(record, null, null)];

        Assert.Empty(RunHistory.Filtered(runs, BackupStatus.Complete, ""));
        Assert.Equal("Backed up with warnings", Assert.Single(RunHistory.Filtered(runs, BackupStatus.Warn, "")).Title);
        Assert.Equal("Clean-up failed", Assert.Single(RunHistory.FilteredActivity(runs, BackupStatus.Failed, "")).Run.Title);
        Assert.Same(record.CleanUp, Assert.Single(RunHistory.FilteredActivity(runs, null, "LOCKED")).Run);
        Assert.Equal(BackupStatus.Failed, Assert.Single(RunHistory.FilteredActivity(runs, null, "clean-up")).Run.Result);
    }

    [Fact]
    public void ABuildThatDoesNotKnowCleanUpsStillReadsTheErrorOnTheBackup()
    {
        const string couldNotDelete = "Could not delete old snapshots: Fatal: repository is locked";
        var record = new RunRecord { StartedAt = Noon.AddMinutes(-10), FinishedAt = Noon.AddMinutes(-7), Status = BackupStatus.Complete, Message = couldNotDelete, CleanUp = new CleanUpOutcome(BackupStatus.Failed, Noon.AddMinutes(-8), Noon.AddMinutes(-7), couldNotDelete) };

        using var document = JsonDocument.Parse(JsonSerializer.Serialize(new AppConfig { Runs = [RunEntry.FromBackup(record, null, null)] }, ConfigStore.JsonOptions));

        var run = document.RootElement.GetProperty("runs")[0];
        Assert.Equal("complete", run.GetProperty("status").GetString());
        Assert.Equal(couldNotDelete, run.GetProperty("message").GetString());
    }

    [Fact]
    public void ABackupKeepsAWarningOfItsOwnBesideItsCleanUp()
    {
        const string couldNotDelete = "Could not delete old snapshots: Fatal: repository is locked";
        const string withNote = couldNotDelete + " · Some folders were read as they are, not from a disk snapshot, and FUTO Backups could not note this on the snapshot.";
        var cleanUp = new CleanUpOutcome(BackupStatus.Failed, Noon.AddMinutes(-8), Noon.AddMinutes(-7), couldNotDelete);
        var record = new RunRecord { StartedAt = Noon.AddMinutes(-10), FinishedAt = Noon.AddMinutes(-7), Status = BackupStatus.Complete, Message = withNote, CleanUp = cleanUp };

        var entry = RunEntry.FromBackup(record, "support.ndjson", "ABCD-1234");

        Assert.Equal(new RunEntry(RunKind.Backup, BackupStatus.Complete, record.StartedAt, record.FinishedAt, withNote, "support.ndjson", "ABCD-1234") { CleanUp = cleanUp }, entry);
        Assert.Equal(BackupStatus.Warn, entry.Result);
    }

    [Fact]
    public void ABackupKeepsTheFilesItResumedFromAnInterruptedBackup()
    {
        var record = new RunRecord { StartedAt = Noon.AddMinutes(-10), FinishedAt = Noon, Status = BackupStatus.Complete, FilesResumed = 3, BytesResumed = 300 };

        var entry = RunEntry.FromBackup(record, null, null);

        Assert.Equal(new RunEntry(RunKind.Backup, BackupStatus.Complete, record.StartedAt, record.FinishedAt) { FilesResumed = 3, BytesResumed = 300 }, entry);
    }

    [Fact]
    public void ABackupThatCompletedWithAMessageIsFiledUnderWarnings()
    {
        IReadOnlyList<RunEntry> runs = [Run(1, BackupStatus.Complete, message: "FUTO Backups kept the old snapshots because the snapshot retention setting is not valid"), Run(2, BackupStatus.Complete)];

        Assert.Equal("Backed up with warnings", Assert.Single(RunHistory.Filtered(runs, BackupStatus.Warn, "")).Title);
        Assert.Equal(Noon.AddMinutes(-2), Assert.Single(RunHistory.Filtered(runs, BackupStatus.Complete, "")).StartedAt);
    }

    [Fact]
    public void ARestoreThatCompletedWithAMessageIsFiledUnderWarnings()
    {
        IReadOnlyList<RunEntry> runs = [Run(1, BackupStatus.Complete, RunKind.Restore, "Two folders could not be restored")];

        Assert.Equal("Restore complete with warnings", Assert.Single(RunHistory.Filtered(runs, BackupStatus.Warn, "")).Title);
        Assert.Empty(RunHistory.Filtered(runs, BackupStatus.Complete, ""));
    }

    [Fact]
    public void CleanUpAndRestoreRowsAreOrderedByTheirOwnStartTimes()
    {
        var backup = Run(10, BackupStatus.Complete) with { CleanUp = new CleanUpOutcome(BackupStatus.Complete, Noon.AddMinutes(-2), Noon.AddMinutes(-1)) };
        var restore = Run(6, BackupStatus.Complete, RunKind.Restore);

        Assert.Equal(["Clean-up complete", "Restore complete", "Backup complete"], RunHistory.FilteredActivity([restore, backup], null, "").Select(pair => pair.Run.Title));
    }

    [Theory]
    [InlineData(BackupStatus.Complete, "Clean-up complete")]
    [InlineData(BackupStatus.Failed, "Clean-up failed")]
    [InlineData(BackupStatus.Cancelled, "Clean-up cancelled")]
    public void EveryCleanUpResultHasItsOwnTitle(BackupStatus status, string title) =>
        Assert.Equal(title, new CleanUpOutcome(status, Noon, Noon).Title);

    [Fact]
    public void AnInterruptedRunWhoseEndIsUnknownHasNoDuration()
    {
        IListedRun interrupted = new RunEntry(RunKind.Backup, BackupStatus.Incomplete, Noon, Noon);
        IListedRun partialRestore = Run(1, BackupStatus.Incomplete, RunKind.Restore);
        IListedRun failed = new RunEntry(RunKind.Backup, BackupStatus.Failed, Noon, Noon);

        Assert.Null(interrupted.Duration);
        Assert.Equal(TimeSpan.FromMinutes(3), partialRestore.Duration);
        Assert.Equal(TimeSpan.Zero, failed.Duration);
    }

    [Fact]
    public void ACleanUpSurvivesTheConfigFileRoundTripWithoutANewRunKind()
    {
        var backup = Run(10, BackupStatus.Complete, message: "Deleting old snapshots stopped early") with { CleanUp = new CleanUpOutcome(BackupStatus.Cancelled, Noon.AddMinutes(-8), Noon.AddMinutes(-7), "Deleting old snapshots stopped early") };
        var config = new AppConfig { Runs = [backup], LastRun = new RunRecord { StartedAt = backup.StartedAt, FinishedAt = backup.FinishedAt, Status = BackupStatus.Complete, CleanUp = backup.CleanUp } };

        var json = JsonSerializer.Serialize(config, ConfigStore.JsonOptions);
        var read = JsonSerializer.Deserialize<AppConfig>(json, ConfigStore.JsonOptions)!;

        Assert.Equal(config.Runs, read.Runs);
        Assert.Equal(config.LastRun with { CleanUp = null }, read.LastRun);
        using var document = JsonDocument.Parse(json);
        Assert.False(document.RootElement.GetProperty("lastRun").TryGetProperty("cleanUp", out _));
        var run = document.RootElement.GetProperty("runs")[0];
        Assert.Equal("backup", run.GetProperty("kind").GetString());
        Assert.Equal("cancelled", run.GetProperty("cleanUp").GetProperty("status").GetString());
        Assert.Equal(["status", "startedAt", "finishedAt", "message"], run.GetProperty("cleanUp").EnumerateObject().Select(property => property.Name));
        Assert.Equal(["kind", "status", "startedAt", "finishedAt", "message", "cleanUp"], run.EnumerateObject().Select(property => property.Name));
    }

    [Fact]
    public void ARunSavedBeforeCleanUpsWereListedLoadsWithoutOne()
    {
        const string saved = """{"runs":[{"kind":"backup","status":"complete","startedAt":"2026-11-25T11:50:00+00:00","finishedAt":"2026-11-25T11:53:00+00:00","Duration":"00:03:00","Title":"Backup complete"}]}""";

        var read = JsonSerializer.Deserialize<AppConfig>(saved, ConfigStore.JsonOptions)!;

        var run = Assert.Single(read.Runs!);
        Assert.Null(run.CleanUp);
        Assert.Same(run, Assert.Single(RunHistory.FilteredActivity(read.Runs, null, "")).Run);
    }

    [Fact]
    public void ARunSurvivesTheConfigFileRoundTrip()
    {
        var config = new AppConfig { Runs = [Run(5, BackupStatus.Warn, message: "2 files")] };
        var read = JsonSerializer.Deserialize<AppConfig>(JsonSerializer.Serialize(config, ConfigStore.JsonOptions), ConfigStore.JsonOptions)!;

        Assert.Equal(config.Runs, read.Runs);
        Assert.Equal(TimeSpan.FromMinutes(3), read.Runs![0].Duration);
    }

    [Theory]
    [InlineData(BackupStatus.Complete, "Restore complete")]
    [InlineData(BackupStatus.Cancelled, "Restore cancelled")]
    [InlineData(BackupStatus.Incomplete, "Restore stopped early")]
    [InlineData(BackupStatus.Failed, "Restore failed")]
    public void EveryRestoreResultHasItsOwnTitle(BackupStatus status, string title) =>
        Assert.Equal(title, Run(1, status, RunKind.Restore).Title);

    [Fact]
    public void ASnapshotIsMatchedToTheSuccessfulBackupThatWasRunningWhenItWasTaken()
    {
        var made = new RunEntry(RunKind.Backup, BackupStatus.Complete, Noon.AddMinutes(-30), Noon.AddMinutes(-20));
        var earlier = new RunEntry(RunKind.Backup, BackupStatus.Warn, Noon.AddHours(-5), Noon.AddHours(-4));
        var restore = new RunEntry(RunKind.Restore, BackupStatus.Complete, Noon.AddMinutes(-31), Noon.AddMinutes(-10));
        var cancelled = new RunEntry(RunKind.Backup, BackupStatus.Cancelled, Noon.AddMinutes(-29), Noon.AddMinutes(-28));
        IReadOnlyList<RunEntry> runs = [restore, cancelled, made, earlier];

        Assert.Equal(made.FinishedAt, RunHistory.FinishOfBackupRunningAt(runs, Noon.AddMinutes(-29)));
        Assert.Equal(earlier.FinishedAt, RunHistory.FinishOfBackupRunningAt(runs, Noon.AddHours(-5)));
        Assert.Null(RunHistory.FinishOfBackupRunningAt(runs, Noon.AddDays(-1)));
        Assert.Null(RunHistory.FinishOfBackupRunningAt(null, Noon));
    }

    [Fact]
    public void TheLastSuccessfulBackupSkipsFailedCancelledAndRestoreRuns()
    {
        IReadOnlyList<RunEntry> runs = [Run(1, BackupStatus.Failed), Run(2, BackupStatus.Complete, RunKind.Restore), Run(3, BackupStatus.Cancelled), Run(4, BackupStatus.Warn), Run(5, BackupStatus.Complete)];

        Assert.Equal(Noon.AddMinutes(-4 + 3), RunHistory.LastSuccessfulBackup(runs));
        Assert.Null(RunHistory.LastSuccessfulBackup([Run(1, BackupStatus.Failed)]));
    }
}
