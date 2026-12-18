using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Presentation.ViewModels;

public sealed record SnapshotItem(Snapshot Snapshot, bool IsLatest, bool IsFirstInDay, BackupWarnings? Warnings, bool CanRestore, string? RestoreHelp = null)
{
    public string TimeText { get; } = Format.Time(Snapshot.Time);

    public string TimeTooltip { get; } = Format.Absolute(Snapshot.Time);

    public string RestoreDescription => RestoreHelp is { } help ? $"{TimeTooltip}. {help}" : TimeTooltip;

    public string Summary => string.Join(" · ", new[]
    {
        Snapshot.TotalFilesProcessed is { } files ? Format.Count(files, Text.CommonOneFile, Text.HistoryFiles) : null,
        Snapshot.TotalBytesProcessed is { } bytes ? Format.Bytes(bytes) : null,
    }.OfType<string>());

    public string AddedText => Snapshot.DataAdded is { } added ? $"+{Format.Bytes(added)}" : string.Empty;

    public bool HasAdded => Snapshot.DataAdded is not null;

    public bool IsOlder => !IsLatest;

    public bool HasWarnings => Warnings is { Total: > 0 };

    public string WarningsText => Warnings?.Total == 1 ? Text.HistoryOneWarning : string.Format(CultureInfo.CurrentCulture, Text.HistoryWarnings, Warnings?.Total);

    public string ShortId => Snapshot.ShortId;

    public bool IsPartialDiskSnapshot => Snapshot.Tags.Contains(DiskSnapshotTags.Partial);

    public string DiskSnapshotTooltip => IsPartialDiskSnapshot ? Text.HistoryPartialSnapshot : string.Empty;
}

public sealed record SnapshotDay(string Title, IReadOnlyList<SnapshotItem> Snapshots)
{
    public bool Equals(SnapshotDay? other) => other is not null && Title == other.Title && Snapshots.SequenceEqual(other.Snapshots);

    public override int GetHashCode() => HashCode.Combine(Title, Snapshots.Count);
}

public sealed record RunItem(string Title, string Detail, StatusIcon Icon, bool IsRunning, string? SupportLog = null, string? SupportCode = null)
{
    public bool HasSupportLog => SupportLog is not null && File.Exists(SupportLog);

    public bool HasSupportCode => SupportCode is not null;

    public string SupportCodeText => SupportCode is { } code ? string.Format(CultureInfo.CurrentCulture, Text.HistorySupportCode, code) : string.Empty;

    public static RunItem From(RunEntry run, bool labelled = false) => From(run, run, labelled);

    public static RunItem From(IListedRun run, RunEntry entry, bool labelled = false) => new(
        run.Title,
        string.Join(" · ", new[] { Format.Absolute(run.StartedAt), run.Duration is { } duration ? RunHistory.DurationText(duration) : null, labelled ? entry.Target.Title() : null, run.Message }.OfType<string>()),
        run is RunEntry { Kind: RunKind.Restore, Result: BackupStatus.Complete } ? StatusIcon.Download : run.Result switch
        {
            BackupStatus.Complete => StatusIcon.Check,
            BackupStatus.Warn => StatusIcon.Warning,
            BackupStatus.Failed => StatusIcon.Cross,
            _ => StatusIcon.Pause,
        },
        false,
        entry.SupportLog,
        entry.SupportCode);

    public static RunItem Waiting(IReadOnlyList<BackupCondition> conditions, DateTimeOffset due) =>
        new(BackupCondition.WaitingText(conditions), string.Format(CultureInfo.CurrentCulture, Text.HistoryDueSince, Format.Relative(due, true)), StatusIcon.Pause, false);
}

public sealed partial class HistoryViewModel(AppModel model, IPickers pickers, IDialogs dialogs, IFileReveal files) : ModelViewModel(model)
{
    private bool awaitingRestore;
    private DateTimeOffset? activitySeenAt;

    [ObservableProperty]
    public partial string RestoreResultTitle { get; private set; } = string.Empty;

    [ObservableProperty]
    public partial string RestoreResultMessage { get; private set; } = string.Empty;

    [ObservableProperty]
    public partial StatusTint RestoreResultTint { get; private set; }

    [ObservableProperty]
    public partial bool CanRevealRestored { get; private set; }

    [ObservableProperty]
    public partial bool IsRestoreResultOpen { get; set; }

    protected override void OnModelChanged()
    {
        activitySeenAt = Model.Activity is null ? null : activitySeenAt ?? DateTimeOffset.Now;
        if (!awaitingRestore || Model.Activity is not null) return;
        awaitingRestore = false;
        if (Model.Config.Runs is not [{ Kind: RunKind.Restore } run, ..]) return;
        CanRevealRestored = Model.RestoredFolders.Count > 0;
        RestoreResultTint = run.Status switch
        {
            BackupStatus.Complete => StatusTint.Success,
            BackupStatus.Cancelled => StatusTint.Neutral,
            BackupStatus.Failed => StatusTint.Critical,
            _ => StatusTint.Caution,
        };
        RestoreResultTitle = run.Title;
        RestoreResultMessage = CanRevealRestored ? string.Join(", ", Model.RestoredFolders) : run.Message ?? string.Empty;
        IsRestoreResultOpen = true;
    }

    [RelayCommand]
    private Task RefreshAsync() => HasSnapshotAccess ? Model.RefreshSnapshotsAsync() : Task.CompletedTask;

    [RelayCommand]
    private async Task RevealRestoredAsync()
    {
        if (Model.RestoredFolders is [{ } folder, ..])
        {
            await files.RevealAsync(folder);
        }
    }

    [RelayCommand]
    private async Task SaveSupportLogAsync(string source)
    {
        try
        {
            if (await pickers.PickSaveFileAsync(Path.GetFileName(source), Text.HistorySupportLogFileType, ".ndjson") is not { } target) return;
            File.Copy(source, target, true);
        }
        catch (Exception error)
        {
            Model.LastError = ErrorMessage.Text(error, Model.Config.ServerDisplayName);
        }
    }

    [RelayCommand]
    private async Task ShowWarningsAsync(SnapshotItem item)
    {
        if (item.Warnings is { } warnings)
        {
            await dialogs.ShowWarningsAsync(warnings);
        }
    }

    [RelayCommand]
    private async Task BrowseAsync(SnapshotItem item)
    {
        var source = Model.SnapshotSource;
        if (await dialogs.BrowseSnapshotAsync(item.Snapshot, source) is not { } selection) return;
        var target = await PickTargetAsync();
        if (target is null) return;
        Model.RestoreSelection(source, item.Snapshot, selection, target);
    }

    [RelayCommand]
    private async Task RestoreAsync(SnapshotItem item)
    {
        var source = Model.SnapshotSource;
        var target = await PickTargetAsync();
        if (target is null) return;
        Model.RestoreSnapshot(source, item.Snapshot, target);
    }

    private async Task<string?> PickTargetAsync()
    {
        string? path;
        try
        {
            path = await pickers.PickFolderAsync(Text.HistoryRestoreHere, StandardFolder.Downloads);
        }
        catch (Exception error)
        {
            Model.LastError = ErrorMessage.Text(error, Model.Config.ServerDisplayName);
            return null;
        }

        if (path is null) return null;
        IsRestoreResultOpen = false;
        awaitingRestore = true;
        return path;
    }

    private static readonly BackupStatus?[] RunFilters = [null, BackupStatus.Complete, BackupStatus.Warn, BackupStatus.Failed, BackupStatus.Cancelled, BackupStatus.Incomplete];

    public static IReadOnlyList<string> RunFilterLabels => [Text.HistoryFilterAll, Text.HistoryFilterComplete, Text.HistoryFilterWarnings, Text.HistoryFilterFailed, Text.StatusCancelled, Text.HistoryFilterInterrupted];

    private int runFilterIndex;
    private string runQuery = string.Empty;

    public int RunFilterIndex
    {
        get => runFilterIndex;
        set
        {
            if (value < 0 || !SetProperty(ref runFilterIndex, value)) return;
            OnPropertyChanged(nameof(Runs));
            OnPropertyChanged(nameof(HasRuns));
            OnPropertyChanged(nameof(HasNoRuns));
        }
    }

    public string RunQuery
    {
        get => runQuery;
        set
        {
            if (!SetProperty(ref runQuery, value)) return;
            OnPropertyChanged(nameof(Runs));
            OnPropertyChanged(nameof(HasRuns));
            OnPropertyChanged(nameof(HasNoRuns));
        }
    }

    public IReadOnlyList<RunItem> Runs
    {
        get
        {
            var labelled = Model.Config.S3 is not null || Model.Config.Runs?.Any(run => run.Target == BackupDestination.S3) == true;
            var finished = RunHistory.FilteredActivity(Model.Config.Runs, RunFilters[runFilterIndex], runQuery).Select(pair => RunItem.From(pair.Run, pair.Entry, labelled));
            return runFilterIndex == 0 && CurrentRun() is { } current && Matches(current, runQuery.Trim())
                ? [current, .. finished]
                : finished.ToList();
        }
    }

    private RunItem? CurrentRun()
    {
        if (Model.Activity is { } activity)
        {
            var started = Model.Config.ActiveRunStartedAt ?? Model.RestoreStartedAt ?? activitySeenAt ?? DateTimeOffset.Now;
            return new RunItem(Model.Status.Title, string.Format(CultureInfo.CurrentCulture, Text.HistoryStarted, Format.Relative(started)), activity == ActivityPhase.Restoring ? StatusIcon.Download : StatusIcon.Upload, true);
        }

        return Model.WaitingFor.Count > 0 && Model.Config.ScheduleReference is { } reference && Model.Config.Schedule.FirstRunAfter(reference, TimeZoneInfo.Local) is { } due
            ? RunItem.Waiting(Model.WaitingFor, due)
            : null;
    }

    private static bool Matches(RunItem item, string query) =>
        query.Length == 0 || item.Title.Contains(query, StringComparison.CurrentCultureIgnoreCase) || item.Detail.Contains(query, StringComparison.CurrentCultureIgnoreCase);

    public bool HasNoRuns => Runs.Count == 0;

    public bool HasRuns => !HasNoRuns;

    public string RetentionLine => string.Format(CultureInfo.CurrentCulture, Text.HistoryRetentionLine, (Model.Config.For(Model.SnapshotSource).IsWriteOnce ? SnapshotRetention.KeepAll : Model.Config.SnapshotRetention).Summary);

    public IReadOnlyList<SnapshotDay> SnapshotDays
    {
        get
        {
            var snapshots = Model.Snapshots;
            var latest = snapshots.Count > 0 ? snapshots[0] : null;
            return snapshots
                .GroupBy(snapshot => snapshot.Time.ToLocalTime().Date)
                .Select(day => new SnapshotDay(Format.Day(day.Key), day.Select((snapshot, index) =>
                    new SnapshotItem(snapshot, snapshot == latest, index == 0, Model.Config.LastRunFor(Model.SnapshotSource)?.WarningsForSnapshot(snapshot.Id), Model.CanRestore, Model.RestoreUnavailableReason)).ToList()))
                .ToList();
        }
    }

    public static IReadOnlyList<string> SnapshotSourceLabels => [.. Enum.GetValues<BackupDestination>().Select(destination => destination.Title())];

    public bool ShowsSnapshotSource => Model.HasBothDestinations;

    public int SnapshotSourceIndex
    {
        get => (int)Model.SnapshotSource;
        set
        {
            if (value < 0 || value == SnapshotSourceIndex) return;
            Model.ChooseSnapshotSource((BackupDestination)value);
        }
    }

    public bool HasSnapshots => Model.Snapshots.Count > 0;

    private bool HasSnapshotAccess => Model.HasAccess(Model.SnapshotSource);

    public bool ShowsSignedOut => !HasSnapshots && !HasSnapshotAccess;

    public bool ShowsSnapshotsLoading => !HasSnapshots && HasSnapshotAccess && Model.SnapshotsLoad is SnapshotsLoad.Loading or SnapshotsLoad.NotLoaded;

    public bool ShowsSnapshotsEmpty => !HasSnapshots && HasSnapshotAccess && Model.SnapshotsLoad == SnapshotsLoad.Loaded;

    public bool ShowsSnapshotsFailed => !HasSnapshots && HasSnapshotAccess && Model.SnapshotsLoad == SnapshotsLoad.Failed;

    public string SnapshotsError => Model.SnapshotsError ?? string.Empty;

    public bool CanRefreshSnapshots => HasSnapshotAccess && Model.SnapshotsLoad != SnapshotsLoad.Loading;

    public bool IsRestoring => Model.Activity == ActivityPhase.Restoring;

    public bool CanRestore => Model.CanRestore;

    public bool RestoreStoppedEarly => Model.RestoreStoppedEarly;
}
