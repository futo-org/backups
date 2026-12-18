using System.Globalization;

using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Presentation.ViewModels;

public sealed record FolderItem(string Path, PathStyle Style)
{
    public string Name => Style.FolderName(Path);

    public string RemoveLabel => string.Format(CultureInfo.CurrentCulture, Text.OverviewStopBackingUp, Path);

    public string RevealLabel => string.Format(CultureInfo.CurrentCulture, Text.OverviewShowInFileExplorer, Path);
}

public sealed partial class OverviewViewModel(AppModel model, IDialogs dialogs) : ModelViewModel(model)
{
    private const int PillLimit = 4;

    private static readonly DayOfWeek[] WeekOrder =
        [DayOfWeek.Monday, DayOfWeek.Tuesday, DayOfWeek.Wednesday, DayOfWeek.Thursday, DayOfWeek.Friday, DayOfWeek.Saturday, DayOfWeek.Sunday];

    private string? rejectedFor;
    private string? checkedCron;
    private TimeZoneInfo? checkedZone;
    private CronCheck savedCheck;

    internal Func<DateTimeOffset> Now { get; init; } = () => DateTimeOffset.Now;

    private Schedule Schedule => Model.Config.Schedule;

    public string[] Weekdays { get; } = WeekOrder.Select(day => CultureInfo.CurrentCulture.DateTimeFormat.GetDayName(day)).ToArray();

    public int ScheduleIndex
    {
        get => (int)Schedule.Kind;
        set
        {
            if (value < 0 || value == ScheduleIndex) return;
            var kind = (ScheduleKind)value;
            Model.SetSchedule(Schedule with { Kind = kind, Cron = kind == ScheduleKind.Custom ? Schedule.Cron ?? Schedule.ExampleCron : Schedule.Cron });
        }
    }

    public int WeekdayIndex
    {
        get => Array.IndexOf(WeekOrder, Schedule.Weekday);
        set
        {
            if (value < 0 || value == WeekdayIndex) return;
            Model.SetSchedule(Schedule with { Weekday = WeekOrder[value] });
        }
    }

    public TimeSpan ScheduleTime
    {
        get => new(Schedule.Hour, Schedule.Minute, 0);
        set
        {
            if (value == ScheduleTime) return;
            Model.SetSchedule(Schedule with { Hour = value.Hours, Minute = value.Minutes });
        }
    }

    public string ScheduleDescription => Schedule.Kind switch
    {
        ScheduleKind.Manual => Text.OverviewScheduleManual,
        ScheduleKind.Hourly => Text.OverviewScheduleHourly,
        ScheduleKind.Daily => Text.OverviewScheduleDaily,
        ScheduleKind.Custom => Text.OverviewScheduleCustom,
        _ => string.Format(CultureInfo.CurrentCulture, Text.OverviewScheduleWeekly, Weekdays[WeekdayIndex]),
    };

    public bool ShowsTime => Schedule.Kind is ScheduleKind.Daily or ScheduleKind.Weekly;

    public bool ShowsCron => Schedule.Kind == ScheduleKind.Custom;

    public string CronText => Schedule.Cron ?? Schedule.ExampleCron;

    public string CronDraft
    {
        get => CronText;
        set
        {
            if (Schedule.Check(value, DateTimeOffset.Now, TimeZoneInfo.Local) == CronCheck.Invalid)
            {
                rejectedFor = CronText;
            }
            else
            {
                rejectedFor = null;
                Model.SetSchedule(Schedule with { Kind = ScheduleKind.Custom, Cron = value.Trim() });
            }

            NotifyChanges();
        }
    }

    protected override void OnModelChanged()
    {
        checkedCron = null;
        if (rejectedFor != CronText)
        {
            rejectedFor = null;
        }
    }

    private CronCheck SavedCheck
    {
        get
        {
            var cron = CronText;
            var zone = TimeZoneInfo.Local;
            if (checkedCron != cron || !zone.Equals(checkedZone))
            {
                checkedCron = cron;
                checkedZone = zone;
                savedCheck = Schedule.Check(cron, Now(), zone);
            }

            return savedCheck;
        }
    }

    private CronCheck ShownCheck => rejectedFor == CronText ? CronCheck.Invalid : ShowsCron ? SavedCheck : CronCheck.Valid;

    public string CronMessage => ShownCheck switch
    {
        CronCheck.Invalid => Text.ScheduleCronInvalid,
        CronCheck.NeverRuns => Text.ScheduleCronNeverRuns,
        CronCheck.TooFrequent => Text.ScheduleCronTooFrequent,
        _ => string.Empty,
    };

    public StatusTint CronMessageTint => ShownCheck == CronCheck.Invalid ? StatusTint.Critical : StatusTint.Neutral;

    public bool HasCronMessage => CronMessage.Length > 0;

    public string UpcomingRuns => Schedule.Kind == ScheduleKind.Manual || Model.Config.SchedulePaused
        ? string.Empty
        : Schedule.UpcomingRuns(Model.Config.ScheduleReference, DateTimeOffset.Now, TimeZoneInfo.Local, 3) switch
        {
            [] => string.Empty,
            var runs => string.Format(CultureInfo.CurrentCulture, Text.OverviewUpcomingRuns, Format.List(runs.Select(run => Format.Relative(run, true)).ToList())),
        };

    public bool HasUpcomingRuns => UpcomingRuns.Length > 0;

    public bool ShowsWeekday => Schedule.Kind == ScheduleKind.Weekly;

    public bool CanPauseSchedule => Schedule.Kind != ScheduleKind.Manual;

    public bool IsSchedulePaused => Model.Config.SchedulePaused;

    public string PauseLabel => IsSchedulePaused ? Text.OverviewResumeSchedule : Text.OverviewPauseSchedule;

    public IReadOnlyList<FolderItem> FolderPills => Model.Config.Folders.Take(PillLimit).Select(path => new FolderItem(path, Model.Desktop.PathStyle)).ToList();

    public string ExtraFolderText => $"+{Model.Config.Folders.Count - PillLimit}";

    public bool HasExtraFolders => Model.Config.Folders.Count > PillLimit;

    public bool HasFolders => Model.Config.Folders.Count > 0;

    public bool IsMissingRecoveryKey => Model.IsMissingRecoveryKey;

    public string ProtectedText => Model.ProtectedText;

    public string SnapshotCountText => Model.SnapshotsLoad == SnapshotsLoad.Loaded ? Model.Snapshots.Count.ToString("N0", CultureInfo.CurrentCulture) : Text.CommonUnknown;

    public string NextBackupTooltip => Model.NextBackupBlocker is null && Model.NextRun is { } next ? Format.Absolute(next) : string.Empty;

    private IEnumerable<RunRecord> LastRuns => Model.Destinations.DefaultIfEmpty(BackupDestination.Futo).Select(Model.Config.LastRunFor).OfType<RunRecord>();

    public BackupWarnings? Warnings =>
        Model.Activity is null && LastRuns.Where(run => run is { Status: BackupStatus.Warn, Warnings.Total: > 0 }).Select(run => run.Warnings!).ToList() is { Count: > 0 } all
            ? BackupWarnings.Merging(all, Model.Desktop.PathStyle)
            : null;

    public bool HasWarnings => Warnings is not null;

    public string LastResultDetail => Model.Activity is null && Model.Config.CombinedLastRun(Model.Destinations) is { Status: BackupStatus.Complete or BackupStatus.Warn } run ? RunSummary.Detail(run) : string.Empty;

    public bool HasLastResultDetail => LastResultDetail.Length > 0;

    public CloudOnlySkip? CloudOnly => Model.Activity is null && LastRuns.Select(run => run.CloudOnlySkipped).FirstOrDefault(skip => skip is { Count: > 0 }) is { } skip ? skip : null;

    public bool OffersOtherDestination
    {
        get => Model.OffersOtherDestination;
        set
        {
            if (!value)
            {
                Model.DismissOtherDestinationOffer();
            }
        }
    }

    public string OtherDestinationTitle => string.Format(CultureInfo.CurrentCulture, Text.OfferOtherTitle, Model.OtherDestination.InSentence());

    public string OtherDestinationBody => Model.OtherDestination == BackupDestination.S3 ? Text.OfferS3Body : Text.OfferFutoBody;

    public string OtherDestinationAction => Model.OtherDestination == BackupDestination.S3 ? Text.S3UseOwn : Model.HasSession ? Text.StorageBackUpHere : Text.CommonSignIn;

    public bool ShowsCloudOnlyNotice => CloudOnly is not null;

    public string CloudOnlyHeadline => CloudOnly?.Headline ?? string.Empty;

    public bool ShowsFailureNotificationHint => Model.Activity is null && Model.Config.ShowsFailureNotificationHint(Model.Config.SendsFailureNotifications);

    public bool IsMissingOnService => Model.MissingOnService;

    [RelayCommand]
    private void TogglePause() => Model.SetSchedulePaused(!IsSchedulePaused);

    [RelayCommand]
    private void TurnOnFailureNotifications() => Model.SetFailureNotifications(true);

    [RelayCommand]
    private void DismissFailureHint() => Model.UpdateConfig(config => config with { FailureNotificationHintDismissedAt = DateTimeOffset.Now });

    [RelayCommand]
    private void StartReplacement() => Model.StartReplacementBackup();

    [RelayCommand]
    private async Task SetUpOtherDestinationAsync()
    {
        if (Model.OtherDestination == BackupDestination.S3)
        {
            await dialogs.ShowS3StorageAsync();
            return;
        }

        if (Model.HasSession)
        {
            Model.LastError = Model.BackUpToFuto();
            return;
        }

        await Model.StartLoginAsync();
    }

    [RelayCommand]
    private void DismissOtherDestination() => Model.DismissOtherDestinationOffer();

    [RelayCommand]
    private async Task ShowWarningsAsync()
    {
        if (Warnings is { } warnings)
        {
            await dialogs.ShowWarningsAsync(warnings);
        }
    }

    [RelayCommand]
    private async Task ShowCloudOnlyAsync()
    {
        if (CloudOnly is { } skip)
        {
            await dialogs.ShowCloudOnlyAsync(skip);
        }
    }
}
