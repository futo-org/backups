using FutoBackups.Core;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform.Tray;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

public sealed class AttentionTests
{
    private static readonly string[] Folders = ["/home/sam/Documents"];

    private static readonly (string State, StatusInput Input, bool Marked)[] Cases =
    [
        ("preparing", Input(ActivityPhase.Preparing), false),
        ("backing up", Input(ActivityPhase.BackingUp) with { Progress = new BackupProgress(0.42, 10, 4, 1_000_000_000, 420_000_000, 125) }, false),
        ("uploading the last changes", Input(ActivityPhase.BackingUp) with { Progress = new BackupProgress(1, 10, 10, 1_000_000_000, 1_000_000_000, 0) }, false),
        ("finishing", Input(ActivityPhase.Finishing), false),
        ("removing the disk snapshot", Input(ActivityPhase.RemovingDiskSnapshot), false),
        ("tidying up", Input(ActivityPhase.Pruning), false),
        ("restoring", Input(ActivityPhase.Restoring), false),
        ("changing the recovery key", Input(ActivityPhase.ChangingRecoveryKey), false),
        ("cancelling", Input(ActivityPhase.BackingUp) with { IsCancelling = true }, false),
        ("helper missing", Input() with { MissingHelper = "restic is missing from FUTO Backups." }, true),
        ("keyring locked", Input() with { SessionUnavailable = "The keyring is locked." }, true),
        ("signed out", Input() with { SignedOut = true }, true),
        ("recovery key missing", Input() with { MissingRecoveryKey = true }, true),
        ("backup missing on the service", Input() with { MissingOnService = true }, true),
        ("not set up", Input() with { Folders = [], LastRun = null }, true),
        ("ready for the first backup", Input() with { LastRun = null }, false),
        ("complete", Input(), false),
        ("complete with warnings", Input(lastRun: Run(BackupStatus.Warn, "2 files could not be read")), true),
        ("failed", Input(lastRun: Run(BackupStatus.Failed, "Disk full")), true),
        ("offline", Input(lastRun: Run(BackupStatus.Failed, ConnectionFailure.Unreachable.Message("futo.cloud"))), true),
        ("interrupted", Input(lastRun: Run(BackupStatus.Incomplete)), true),
        ("cancelled", Input(lastRun: Run(BackupStatus.Cancelled)), false),
        ("skipped", Input(lastRun: Run(BackupStatus.Skipped)), false),
        ("paused", Input() with { SchedulePaused = true }, false),
        ("paused after a cancelled backup", Input(lastRun: Run(BackupStatus.Cancelled)) with { SchedulePaused = true }, false),
        ("paused after a failed backup", Input(lastRun: Run(BackupStatus.Failed, "Disk full")) with { SchedulePaused = true }, true),
        ("paused after warnings", Input(lastRun: Run(BackupStatus.Warn, "2 files could not be read")) with { SchedulePaused = true }, true),
    ];

    public static TheoryData<string, StatusInput, bool> States => [.. Cases];

    public static TheoryData<string, string> ToldByTheCompletion => new()
    {
        { Text.RunBackupComplete, Text.StatusProtected },
        { Text.StatusBackedUpWithWarnings, Text.StatusBackedUpWithWarnings },
        { Text.StatusLastBackupFailed, Text.StatusLastBackupFailed },
        { Text.StatusLastBackupFailed, Text.StatusOffline },
        { Text.StatusOffline, Text.StatusOffline },
        { Text.StatusBackupCancelled, Text.StatusBackupCancelled },
        { Text.StatusBackupInterrupted, Text.StatusBackupInterrupted },
    };

    public static TheoryData<string, string> NotToldByTheCompletion => new()
    {
        { Text.RunBackupComplete, Text.StatusBackedUpWithWarnings },
        { Text.RunBackupComplete, Text.StatusSchedulePaused },
        { Text.StatusBackupCancelled, Text.StatusSchedulePaused },
        { Text.StatusLastBackupFailed, Text.KeyMissingTitle },
    };

    [Theory]
    [MemberData(nameof(States))]
    public void EveryStateThatNeedsTheUserAndOnlyThoseIsMarkedInTheWindowAndTheTray(string state, StatusInput input, bool marked)
    {
        var summary = StatusSummary.For(input);

        var mark = AttentionMark.For(summary.NeedsAttention, summary.Title, null);

        Assert.True(marked == mark.Shown, $"{state}: {summary.Title}");
        Assert.Equal(marked ? Text.StatusNeedsAttention : string.Empty, mark.RowDescription);
        Assert.Equal(marked ? TrayStatus.NeedsAttention : TrayStatus.Active, mark.Tray);
    }

    [Fact]
    public void TheStatesCoverEveryActivityAndEveryResult()
    {
        var inputs = Cases.Select(row => row.Input).ToList();

        Assert.Equal(Enum.GetValues<ActivityPhase>().Order(), inputs.Where(input => input.Activity is not null).Select(input => input.Activity!.Value).Distinct().Order());
        Assert.Equal(Enum.GetValues<BackupStatus>().Order(), inputs.Where(input => input.Activity is null && input.LastRun is not null).Select(input => input.LastRun!.Status).Distinct().Order());
    }

    [Fact]
    public void TheSidebarDescribesProgressWhileABackupRuns()
    {
        var mark = AttentionMark.For(false, Text.StatusBackingUp, "42%");

        Assert.False(mark.Shown);
        Assert.Equal("Backing up, 42%", mark.RowDescription);
    }

    [Fact]
    public void AStatusChangeIsAnnouncedOnceAndNeverOnTheFirstTitle()
    {
        var announcer = new StatusAnnouncer();

        Assert.Null(announcer.Settle(Text.StatusProtected, showsMain: true));
        Assert.Equal(Text.StatusBackingUp, announcer.Settle(Text.StatusBackingUp, showsMain: true));
        Assert.Null(announcer.Settle(Text.StatusBackingUp, showsMain: true));
        Assert.Equal(Text.StatusTidyingUp, announcer.Settle(Text.StatusTidyingUp, showsMain: true));
    }

    [Theory]
    [MemberData(nameof(ToldByTheCompletion))]
    public void TheStatusACompletionAlreadyToldIsLeftToTheCompletion(string completion, string status)
    {
        var announcer = new StatusAnnouncer();
        announcer.Settle(Text.StatusTidyingUp, showsMain: true);

        announcer.CompletionShown(completion);

        Assert.Null(announcer.Settle(status, showsMain: true));
        Assert.Equal(Text.StatusPreparingBackup, announcer.Settle(Text.StatusPreparingBackup, showsMain: true));
    }

    [Theory]
    [MemberData(nameof(NotToldByTheCompletion))]
    public void AStatusTheCompletionDidNotTellIsStillAnnounced(string completion, string status)
    {
        var announcer = new StatusAnnouncer();
        announcer.Settle(Text.StatusBackingUp, showsMain: true);

        announcer.CompletionShown(completion);

        Assert.Equal(status, announcer.Settle(status, showsMain: true));
    }

    [Fact]
    public void ACompletionWithoutAStatusChangeDoesNotSilenceTheNextOne()
    {
        var announcer = new StatusAnnouncer();
        announcer.Settle(Text.StatusProtected, showsMain: true);

        announcer.CompletionShown(Text.RunBackupComplete);
        Assert.Null(announcer.Settle(Text.StatusProtected, showsMain: true));

        Assert.Equal(Text.StatusBackingUp, announcer.Settle(Text.StatusBackingUp, showsMain: true));
    }

    [Theory]
    [InlineData(false, "Backup complete. 12 items · 3 new files")]
    [InlineData(true, "12 items · 3 new files")]
    public void AResultIsToldOnceWhetherOrNotTheToastAnnouncesItsOwnTitle(bool toastsAnnounceThemselves, string announcement) =>
        Assert.Equal(announcement, StatusAnnouncer.CompletionAnnouncement(Text.RunBackupComplete, "12 items · 3 new files", toastsAnnounceThemselves));

    [Fact]
    public void StatusChangesDuringSetUpAreNotAnnouncedNorRepeatedWhenTheMainWindowComesBack()
    {
        var announcer = new StatusAnnouncer();
        announcer.Settle(Text.StatusSignedOut, showsMain: true);

        Assert.Null(announcer.Settle(Text.StatusReadyForFirstBackup, showsMain: false));
        Assert.Null(announcer.Settle(Text.StatusReadyForFirstBackup, showsMain: true));
        Assert.Equal(Text.StatusPreparingBackup, announcer.Settle(Text.StatusPreparingBackup, showsMain: true));
    }

    private static StatusInput Input(ActivityPhase? activity = null, RunRecord? lastRun = null) =>
        new(activity, false, null, null, Folders, lastRun ?? Run(BackupStatus.Complete), false, false, false, "48 GB");

    private static RunRecord Run(BackupStatus status, string? message = null) =>
        new() { StartedAt = DateTimeOffset.Now.AddMinutes(-20), FinishedAt = DateTimeOffset.Now.AddMinutes(-10), Status = status, Message = message };
}
