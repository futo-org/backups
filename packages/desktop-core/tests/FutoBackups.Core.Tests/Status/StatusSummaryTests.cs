using FutoBackups.Core;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Status;

public class StatusSummaryTests
{
    private static StatusInput Input(ActivityPhase? activity = null, RunRecord? lastRun = null, bool paused = false, bool signedOut = false, bool missingKey = false, string[]? folders = null, bool cancelling = false, BackupProgress? progress = null, string? sessionUnavailable = null, DateTimeOffset? lastSuccess = null, bool noBackupFinished = false) =>
        new(activity, cancelling, progress, null, folders ?? [@"C:\Users\test\Documents"], lastRun, paused, signedOut, missingKey, "48 GB", SessionUnavailable: sessionUnavailable, LastSuccess: lastSuccess, NoBackupFinished: noBackupFinished);

    private static RunRecord Run(BackupStatus status, string? message = null) =>
        new() { StartedAt = DateTimeOffset.Now.AddMinutes(-20), FinishedAt = DateTimeOffset.Now.AddMinutes(-10), Status = status, Message = message };

    [Theory]
    [InlineData(BackupStatus.Complete, "Your files are protected", StatusTint.Success, false, StatusAction.BackUp)]
    [InlineData(BackupStatus.Warn, "Backed up with warnings", StatusTint.Caution, true, StatusAction.BackUp)]
    [InlineData(BackupStatus.Failed, "Last backup failed", StatusTint.Critical, true, StatusAction.TryAgain)]
    [InlineData(BackupStatus.Incomplete, "Backup interrupted", StatusTint.Caution, true, StatusAction.BackUp)]
    [InlineData(BackupStatus.Cancelled, "Backup cancelled", StatusTint.Neutral, false, StatusAction.BackUp)]
    public void EveryResultHasItsOwnStateAndMarksTheOnesThatNeedTheUser(BackupStatus status, string title, StatusTint tint, bool attention, StatusAction action)
    {
        var summary = StatusSummary.For(Input(lastRun: Run(status)));
        Assert.Equal(title, summary.Title);
        Assert.Equal(tint, summary.Tint);
        Assert.Equal(attention, summary.NeedsAttention);
        Assert.Equal(action, summary.Action);
    }

    [Fact]
    public void ACompletedBackupWhoseTidyUpFailedKeepsTheMessageAndNeedsTheUser()
    {
        var message = "Could not delete old snapshots: repository is locked";

        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete, message), paused: true));

        Assert.Equal("Backed up with warnings", summary.Title);
        Assert.Equal(message, summary.Subtitle);
        Assert.Equal(StatusTint.Caution, summary.Tint);
        Assert.True(summary.NeedsAttention);
    }

    [Fact]
    public void ATidyUpFailureAtOneDestinationShowsAsAWarningForTheWholeRun()
    {
        var run = new BackupRun([new DestinationRun(BackupDestination.Futo, Run(BackupStatus.Complete)), new DestinationRun(BackupDestination.S3, Run(BackupStatus.Complete, "Could not delete old snapshots: repository is locked"))]);

        var summary = StatusSummary.For(Input(lastRun: run.Combined));

        Assert.Equal("Backed up with warnings", summary.Title);
        Assert.Equal("Your own S3 storage: Could not delete old snapshots: repository is locked", summary.Subtitle);
        Assert.Equal(StatusTint.Caution, summary.Tint);
    }

    [Fact]
    public void ACompletedBackupWithoutAMessageStaysProtected()
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete, string.Empty)));

        Assert.Equal("Your files are protected", summary.Title);
        Assert.Equal(StatusTint.Success, summary.Tint);
        Assert.False(summary.NeedsAttention);
    }

    [Fact]
    public void TheIconFollowsWhatIsHappening()
    {
        Assert.Equal(StatusIcon.Check, StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete))).Icon);
        Assert.Equal(StatusIcon.Cross, StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed))).Icon);
        Assert.Equal(StatusIcon.Upload, StatusSummary.For(Input(ActivityPhase.BackingUp)).Icon);
        Assert.Equal(StatusIcon.Person, StatusSummary.For(Input(signedOut: true)).Icon);
        Assert.Equal(StatusIcon.Pause, StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), paused: true)).Icon);
    }

    [Fact]
    public void AFailureKeepsTheTimeOfTheLastAttemptAndSaysExistingBackupsDidNotChange()
    {
        var subtitle = StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed, "Could not connect to futo.cloud."))).Subtitle;
        Assert.StartsWith("Could not connect to futo.cloud.", subtitle);
        Assert.Contains("existing backups did not change", subtitle);
        Assert.Contains("Last attempt ", subtitle);
    }

    [Fact]
    public void FailuresAndWarningsTakePrecedenceOverPaused()
    {
        Assert.Equal("Last backup failed", StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed), paused: true)).Title);
        Assert.Equal("Backed up with warnings", StatusSummary.For(Input(lastRun: Run(BackupStatus.Warn), paused: true)).Title);
        Assert.Equal("Scheduled backups are paused", StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), paused: true)).Title);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ACancelledRunIsNeverCalledTheLastBackupEvenWhileTheScheduleIsPaused(bool paused)
    {
        var lastSuccess = DateTimeOffset.Now.AddDays(-3);
        var cancelled = Run(BackupStatus.Cancelled);

        var summary = StatusSummary.For(Input(lastRun: cancelled, paused: paused, lastSuccess: lastSuccess));

        Assert.Equal("Backup cancelled", summary.Title);
        Assert.Equal($"Stopped {Format.Relative(cancelled.FinishedAt, true)}. Last backup {Format.Relative(lastSuccess, true)}.", summary.Subtitle);
        Assert.Equal(StatusIcon.Pause, summary.Icon);
        Assert.Equal(cancelled.FinishedAt, summary.Time);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ACancelledFirstBackupSaysNoBackupHasFinishedYet(bool paused)
    {
        var cancelled = Run(BackupStatus.Cancelled);

        var summary = StatusSummary.For(Input(lastRun: cancelled, paused: paused, noBackupFinished: true));

        Assert.Equal("Backup cancelled", summary.Title);
        Assert.Equal($"Stopped {Format.Relative(cancelled.FinishedAt, true)}. No backup has finished yet.", summary.Subtitle);
    }

    [Fact]
    public void ACancelledRunSaysNothingAboutEarlierBackupsWhileThatIsUnknown()
    {
        var cancelled = Run(BackupStatus.Cancelled);

        Assert.Equal($"Stopped {Format.Relative(cancelled.FinishedAt, true)}.", StatusSummary.For(Input(lastRun: cancelled, paused: true)).Subtitle);
    }

    [Fact]
    public void APausedScheduleNamesTheBackupThatFinished()
    {
        var complete = Run(BackupStatus.Complete);

        var summary = StatusSummary.For(Input(lastRun: complete, paused: true, lastSuccess: complete.FinishedAt));

        Assert.Equal("Scheduled backups are paused", summary.Title);
        Assert.Equal($"Last backup {Format.Relative(complete.FinishedAt, true)}. Back up now, or resume the schedule.", summary.Subtitle);
        Assert.Equal(StatusIcon.Pause, summary.Icon);
        Assert.Equal(complete.FinishedAt, summary.Time);
    }

    [Fact]
    public void PausedBeforeTheFirstBackupStillOffersTheFirstBackup()
    {
        var summary = StatusSummary.For(Input(paused: true));

        Assert.Equal("Ready for your first backup", summary.Title);
        Assert.Equal(StatusAction.BackUp, summary.Action);
        Assert.Null(summary.Time);
    }

    [Theory]
    [InlineData(BackupStatus.Complete, false)]
    [InlineData(BackupStatus.Failed, false)]
    [InlineData(BackupStatus.Incomplete, false)]
    [InlineData(BackupStatus.Cancelled, false)]
    [InlineData(BackupStatus.Complete, true)]
    [InlineData(BackupStatus.Failed, true)]
    public void TheTimeIsTheLastRunsWhenTheSubtitleNamesIt(BackupStatus status, bool paused)
    {
        var run = Run(status);

        var summary = StatusSummary.For(Input(lastRun: run, paused: paused));

        Assert.Equal(run.FinishedAt, summary.Time);
        Assert.Contains(Format.Relative(run.FinishedAt, true), summary.Subtitle);
    }

    [Fact]
    public void ThereIsNoTimeWhenTheSubtitleNamesNone()
    {
        var complete = Run(BackupStatus.Complete);

        Assert.Null(StatusSummary.For(Input(lastRun: Run(BackupStatus.Warn, "Could not read 3 files"))).Time);
        Assert.Null(StatusSummary.For(Input(ActivityPhase.BackingUp, lastRun: complete)).Time);
        Assert.Null(StatusSummary.For(Input(ActivityPhase.Restoring, lastRun: complete)).Time);
        Assert.Null(StatusSummary.For(Input(lastRun: complete, signedOut: true)).Time);
        Assert.Null(StatusSummary.For(Input(lastRun: complete, missingKey: true)).Time);
        Assert.Null(StatusSummary.For(Input(lastRun: complete, folders: [])).Time);
        Assert.Null(StatusSummary.For(Input(lastRun: complete) with { MissingOnService = true }).Time);
    }

    [Fact]
    public void SignedOutAndMissingKeyOfferTheirFixInPlace()
    {
        Assert.Equal(StatusAction.SignIn, StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), signedOut: true)).Action);
        Assert.Equal(StatusAction.EnterRecoveryKey, StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), missingKey: true)).Action);
    }

    [Fact]
    public void NotSetUpAndNeverBackedUpAreDistinct()
    {
        Assert.Equal(StatusAction.AddFolders, StatusSummary.For(Input(folders: [])).Action);
        Assert.Equal("Ready for your first backup", StatusSummary.For(Input()).Title);
    }

    [Fact]
    public void ABackupInProgressShowsProgressAndCanBeCancelled()
    {
        var summary = StatusSummary.For(Input(ActivityPhase.BackingUp, progress: new BackupProgress(0.42, 10, 4, 1_000_000_000, 420_000_000, 125)));
        Assert.Equal(0.42, summary.Progress);
        Assert.Equal(StatusAction.Cancel, summary.Action);
        Assert.Equal("420 MB of 1 GB · 2 min left", summary.Subtitle);
        Assert.Equal("Cancelling", StatusSummary.For(Input(ActivityPhase.BackingUp, cancelling: true)).Title);
        Assert.Equal(StatusAction.None, StatusSummary.For(Input(ActivityPhase.Pruning)).Action);
    }

    [Theory]
    [InlineData(ActivityPhase.Preparing, "Cancel Backup")]
    [InlineData(ActivityPhase.BackingUp, "Cancel Backup")]
    [InlineData(ActivityPhase.Restoring, "Cancel Restore")]
    public void CancellingNamesWhatItStops(ActivityPhase phase, string label) => Assert.Equal(label, phase.CancelLabel());

    [Fact]
    public void ABackupMissingFromTheServiceIsNotCalledProtected()
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete)) with { MissingOnService = true });

        Assert.Equal("This PC's backup is missing", summary.Title);
        Assert.True(summary.NeedsAttention);
    }

    [Fact]
    public void AMissingHelperIsShownInsteadOfBackUpNow()
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete)) with { MissingHelper = "restic.exe is missing from FUTO Backups. Reinstall FUTO Backups to fix it." });

        Assert.Equal("FUTO Backups cannot back up", summary.Title);
        Assert.StartsWith("restic.exe is missing", summary.Subtitle);
        Assert.Equal(StatusAction.None, summary.Action);
        Assert.True(summary.NeedsAttention);
    }

    [Theory]
    [InlineData(ConnectionFailure.Unreachable)]
    [InlineData(ConnectionFailure.Offline)]
    public void AFailureToReachTheServerIsShownAsOffline(ConnectionFailure failure)
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed, failure.Message("futo.cloud"))));

        Assert.Equal("Backups are offline", summary.Title);
        Assert.Equal(StatusAction.TryAgain, summary.Action);
        Assert.True(summary.NeedsAttention);
    }

    [Fact]
    public void AServerThatReturnedServiceUnavailableIsAFailedBackupNotOffline()
    {
        var message = ErrorMessage.ResticText("Fatal: unable to open config file: unexpected HTTP response (503): 503 Service Unavailable", "futo.cloud");

        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed, message)));

        Assert.Equal(Text.StatusLastBackupFailed, summary.Title);
        Assert.Equal(StatusAction.TryAgain, summary.Action);
    }

    [Fact]
    public void AnOfflineFailureSaysWhenItWillTryAgain()
    {
        var next = DateTimeOffset.Now.AddHours(1);
        var subtitle = StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed, ConnectionFailure.Unreachable.Message("futo.cloud"))) with { NextRun = next }).Subtitle;

        Assert.EndsWith(FailureNotice.RetrySentence(next, DateTimeOffset.Now), subtitle);
    }

    [Fact]
    public void AFailureThatIsNotAboutTheConnectionDoesNotPromiseARetryTime()
    {
        var subtitle = StatusSummary.For(Input(lastRun: Run(BackupStatus.Failed, "Disk full")) with { NextRun = DateTimeOffset.Now.AddHours(1) }).Subtitle;

        Assert.DoesNotContain("try again", subtitle);
    }

    [Fact]
    public void ASignedOutPcSaysSoInsteadOfItsLastBackup()
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), signedOut: true));

        Assert.Equal(new StatusSummary(Text.StatusSignedOut, Text.StatusSignedOutSubtitle, StatusIcon.Person, StatusTint.Critical, StatusAction.SignIn, NeedsAttention: true), summary);
    }

    [Fact]
    public void AMissingRecoveryKeySaysSoInsteadOfTheLastBackup()
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), missingKey: true));

        Assert.Equal(new StatusSummary(Text.KeyMissingTitle, Text.KeyMissingSubtitle, StatusIcon.Key, StatusTint.Critical, StatusAction.EnterRecoveryKey, NeedsAttention: true), summary);
    }

    [Fact]
    public void ASignInThatCannotBeReadMeansBackupsCannotRun()
    {
        var summary = StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), sessionUnavailable: "The keyring is locked."));

        Assert.Equal(new StatusSummary(Text.StatusCannotBackUp, "The keyring is locked.", StatusIcon.Cross, StatusTint.Critical, StatusAction.None, NeedsAttention: true), summary);
    }

    [Fact]
    public void SigningInComesBeforeTheRecoveryKeyAndAReadableSignInBeforeBoth()
    {
        Assert.Equal(StatusAction.SignIn, StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), signedOut: true, missingKey: true)).Action);
        Assert.Equal(Text.StatusCannotBackUp, StatusSummary.For(Input(lastRun: Run(BackupStatus.Complete), signedOut: true, missingKey: true, sessionUnavailable: "locked")).Title);
        Assert.Equal(StatusAction.Cancel, StatusSummary.For(Input(ActivityPhase.BackingUp, signedOut: true)).Action);
    }

    [Fact]
    public void RemovingTheDiskSnapshotIsAFinishingStepOfItsOwn()
    {
        var summary = StatusSummary.For(Input(ActivityPhase.RemovingDiskSnapshot));

        Assert.Equal((Text.StatusFinishingBackup, Text.StatusRemovingDiskSnapshot, StatusAction.None, true), (summary.Title, summary.Subtitle, summary.Action, summary.Busy));
        Assert.Equal(ActivityPhase.RemovingDiskSnapshot, new EngineActivity.Finishing(FinishingStep.RemovingDiskSnapshot).Phase());
        Assert.Equal(ActivityPhase.Finishing, new EngineActivity.Finishing(FinishingStep.CheckingCloudOnlyFiles).Phase());
    }
}
