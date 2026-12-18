using System.Globalization;
using System.Text.RegularExpressions;

using CommunityToolkit.Mvvm.ComponentModel;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Binding;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Platform;

public enum SnapshotHelperState
{
    Checking,
    Ready,
    Missing,
    Outdated,
    Unsupported,
    Failing,
}

public enum SnapshotLineKind
{
    Snapshot,
    Live,
    Skipped,
}

public sealed record SnapshotLine(SnapshotLineKind Kind, string Text, bool HasIcon = true);

public sealed record SnapshotSourceGroup(string Filesystem, SnapshotLineKind Kind, string Status, IReadOnlyList<string> Folders)
{
    public string Subtitle(string home) => Status + "\n" + string.Join(", ", Folders.Select(folder => Format.AbbreviatedPath(folder, home, PathStyle.Unix)));
}

public sealed partial class DiskSnapshotStatus : ObservableObject, IDisposable
{
    public const int MostSkippedLines = 3;
    public const string PoolFull = "pool-full";
    public const string Quotas = "qgroups";

    public static readonly TimeSpan Debounce = TimeSpan.FromMilliseconds(300);

    public static readonly TimeSpan ProbeLimit = TimeSpan.FromSeconds(20);

    private static readonly PathStyle Style = PathStyle.Unix;

    private readonly AppModel model;
    private readonly IDiskSnapshotBackups snapshots;
    private readonly ISkippedMounts mounts;
    private readonly Func<TimeSpan, CancellationToken, Task> delay;
    private readonly TimeSpan probeLimit;
    private readonly TimeProvider clock;
    private readonly CancellationTokenSource stopping = new();
    private readonly Bindings bindings = new();
    private Dictionary<string, IReadOnlyList<SnapshotLine>> lines = new(StringComparer.Ordinal);
    private AppConfig watched;
    private string failure = string.Empty;
    private int mostFolders;
    private long requested;
    private long applied;
    private bool unavailable;
    private bool disposed;

    public DiskSnapshotStatus(AppModel model, IDiskSnapshotBackups snapshots, ISkippedMounts mounts, Func<TimeSpan, CancellationToken, Task>? delay = null, TimeSpan? probeLimit = null, TimeProvider? clock = null)
    {
        this.model = model;
        this.snapshots = snapshots;
        this.mounts = mounts;
        this.delay = delay ?? Task.Delay;
        this.probeLimit = probeLimit ?? ProbeLimit;
        this.clock = clock ?? TimeProvider.System;
        watched = model.Config;
        bindings.OnAny(model, ModelChanged);
    }

    public SnapshotHelperState Helper { get; private set => SetProperty(ref field, value); } = SnapshotHelperState.Checking;

    public bool IsProbing { get; private set => SetProperty(ref field, value); }

    public bool HasRead { get; private set => SetProperty(ref field, value); }

    public IReadOnlyList<SnapshotSourceGroup> Groups { get; private set => SetProperty(ref field, value); } = [];

    public int Revision { get; private set => SetProperty(ref field, value); }

    public bool IsEnabled => model.Config.UsesDiskSnapshots;

    public bool CanToggle => Helper == SnapshotHelperState.Ready || IsEnabled;

    public bool IsOverCapacity { get; private set => SetProperty(ref field, value); }

    public bool ShowsHelperProblem => HelperIsBroken || IsOverCapacity || unavailable || RunFallback is not null;

    private bool HelperIsBroken => Helper is SnapshotHelperState.Missing or SnapshotHelperState.Outdated or SnapshotHelperState.Unsupported or SnapshotHelperState.Failing;

    public bool ShowsNotice => CanOfferNotice(model.Config.Folders.Count) && (unavailable || RunFallback is not null);

    public string HelperProblem => Helper switch
    {
        SnapshotHelperState.Missing => Text.DiskSnapshotHelperMissing,
        SnapshotHelperState.Outdated => Text.DiskSnapshotHelperOutdated,
        SnapshotHelperState.Unsupported => Text.DiskSnapshotUnsupported,
        SnapshotHelperState.Failing => string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, failure),
        _ when IsOverCapacity => DiskSnapshotFailures.ReadLiveText(DiskSnapshotFailures.TooManyFolders, mostFolders.ToString(CultureInfo.CurrentCulture)),
        _ when RunFallback is { } fallback => string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotsLastRunFallback, fallback.Reason),
        _ when unavailable => Text.DiskSnapshotsUnavailable,
        _ => string.Empty,
    };

    public Task Pending { get; private set; } = Task.CompletedTask;

    public IDiskSnapshotBackups Source => snapshots;

    public IReadOnlyList<SnapshotLine> LinesFor(string folder) => lines.GetValueOrDefault(folder) ?? [];

    public void Refresh()
    {
        if (disposed) return;
        var request = ++requested;
        var config = model.Config;
        Pending = ReadAfterPauseAsync(request, config.Folders.ToList(), config.Excludes.ToList(), config.UsesDiskSnapshots);
    }

    public void RefreshNotice()
    {
        if (CanOfferNotice(model.Config.Folders.Count)) Refresh();
    }

    public async Task<bool> CheckOnboardingNoticeAsync(IReadOnlyList<string> folders)
    {
        if (!CanOfferNotice(folders.Count)) return false;

        var excludes = model.Config.Excludes;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
        deadline.CancelAfter(probeLimit);
        var cancellation = deadline.Token;
        Reading? reading = null;
        try
        {
            reading = await Task.Run(() => ReadAsync(folders, true, cancellation, useProbeDeadline: false), CancellationToken.None).WaitAsync(cancellation);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
        }

        return CanOfferNotice(folders.Count) && (cancellation.IsCancellationRequested
            || reading is not null && reading.IsUnavailable(GroupsOf(reading.Probes, reading.Skipped, folders, excludes), folders.Count));
    }

    public void AcknowledgeNotice() => model.AcknowledgeDiskSnapshotsNotice(clock.GetUtcNow());

    public void SetEnabled(bool enabled) => model.SetDiskSnapshots(enabled);

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        bindings.Dispose();
        stopping.Cancel();
        stopping.Dispose();
    }

    internal static SnapshotLine FolderLine(DiskSnapshotUnit folder, string home) => folder.Source switch
    {
        DiskSnapshotSource.Snapshot => new(SnapshotLineKind.Snapshot, Text.FolderSnapshotRead),
        DiskSnapshotSource.Skipped => SkippedLine(folder, home),
        _ when folder.Reason == DiskSnapshotReasons.Network => new(SnapshotLineKind.Live, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotNetworkLive, Format.AbbreviatedPath(folder.Path, home, Style))),
        _ => new(SnapshotLineKind.Live, LiveText(folder)),
    };

    internal static SnapshotLine SkippedLine(DiskSnapshotUnit unit, string home) =>
        new(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, DiskSnapshotReasons.SkippedText(unit.Reason), Format.AbbreviatedPath(unit.Path, home, Style)));

    internal static IReadOnlyList<SnapshotLine> Lines(string folder, DiskSnapshotProbe? probe, IReadOnlyList<DiskSnapshotUnit> skipped, IReadOnlyList<string> folders, IReadOnlyList<string> excludes, string home)
    {
        var shown = new List<SnapshotLine>();
        if (probe is not null)
        {
            shown.Add(FolderLine(probe.Folder, home));
        }

        var notBackedUp = NotBackedUp([.. probe?.Nested ?? [], .. skipped.Where(unit => Style.IsStrictlyUnder(folder, unit.Path))], folders, excludes);
        shown.AddRange(notBackedUp.Take(MostSkippedLines).Select(unit => SkippedLine(unit, home)));
        if (notBackedUp.Count > MostSkippedLines)
        {
            shown.Add(new SnapshotLine(SnapshotLineKind.Skipped, string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotMore, notBackedUp.Count - MostSkippedLines), HasIcon: false));
        }

        return shown;
    }

    internal static IReadOnlyList<SnapshotSourceGroup> GroupsOf(IReadOnlyList<DiskSnapshotProbe>? probes, IReadOnlyList<DiskSnapshotUnit> skipped, IReadOnlyList<string> folders, IReadOnlyList<string> excludes)
    {
        var groups = new List<(string Filesystem, SnapshotLineKind Kind, string Status, List<string> Folders)>();
        void Add(string filesystem, SnapshotLineKind kind, string status, string path)
        {
            var index = groups.FindIndex(group => group.Filesystem == filesystem && group.Kind == kind && group.Status == status);
            if (index < 0)
            {
                groups.Add((filesystem, kind, status, [path]));
            }
            else if (!groups[index].Folders.Contains(path, StringComparer.Ordinal))
            {
                groups[index].Folders.Add(path);
            }
        }

        foreach (var probe in probes ?? [])
        {
            var key = KeyOf(probe.Folder);
            Add(probe.Folder.Filesystem, key.Kind, key.Status, probe.Folder.Path);
        }

        var notBackedUp = NotBackedUp([.. probes?.SelectMany(probe => probe.Nested) ?? [], .. skipped], folders, excludes);
        bool LeftOut(string path) => notBackedUp.Any(left => Style.IsSameOrUnder(left.Path, path) && !folders.Any(folder => Style.IsStrictlyUnder(left.Path, folder) && Style.IsSameOrUnder(folder, path)));
        foreach (var probe in probes ?? [])
        {
            var read = probe.Nested.Where(unit => unit.Source != DiskSnapshotSource.Skipped && !LeftOut(unit.Path)).ToList();
            foreach (var unit in read)
            {
                if (folders.Any(folder => Style.PathEquals(folder, unit.Path)) || Exclusions.IsExcluded(unit.Path, excludes, Style)) continue;
                var parent = read.Where(other => Style.IsStrictlyUnder(other.Path, unit.Path)).MaxBy(other => other.Path.Length) ?? probe.Folder;
                var key = KeyOf(unit);
                if (parent.Filesystem == unit.Filesystem && KeyOf(parent) == key) continue;
                Add(unit.Filesystem, key.Kind, key.Status, unit.Path);
            }
        }

        foreach (var unit in notBackedUp)
        {
            Add(unit.Filesystem, SnapshotLineKind.Skipped, SkippedGroupText(unit.Reason), unit.Path);
        }

        return groups.Select(group => new SnapshotSourceGroup(group.Filesystem, group.Kind, group.Status, group.Folders)).ToList();
    }

    internal static IReadOnlyList<DiskSnapshotProbe> ReadLiveBeyond(IReadOnlyList<DiskSnapshotProbe> probes, int mostFolders)
    {
        if (probes.Count <= mostFolders) return probes;
        var limit = mostFolders.ToString(CultureInfo.InvariantCulture);
        bool ReadsLive(DiskSnapshotUnit unit) => unit.Source == DiskSnapshotSource.Snapshot || (unit.Source == DiskSnapshotSource.Skipped && !DiskSnapshotReasons.IsSkippedEveryRun(unit.Reason));
        DiskSnapshotUnit Live(DiskSnapshotUnit unit) => ReadsLive(unit) ? unit with { Source = DiskSnapshotSource.Live, Reason = DiskSnapshotFailures.TooManyFolders, Detail = limit } : unit;
        return probes.Select(probe => new DiskSnapshotProbe(Live(probe.Folder), probe.Nested.Select(Live).ToList())).ToList();
    }

    private static (SnapshotLineKind Kind, string Status) KeyOf(DiskSnapshotUnit unit) =>
        unit.Source == DiskSnapshotSource.Snapshot ? (SnapshotLineKind.Snapshot, Text.FolderSnapshotRead) : (SnapshotLineKind.Live, LiveText(unit));

    private static string LiveText(DiskSnapshotUnit folder) => folder.Reason switch
    {
        PoolFull when PoolPercent(folder.Detail) is { } percent => string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotPoolFull, percent),
        Quotas => Text.FolderSnapshotQuotas,
        DiskSnapshotFailures.TooManyFolders => string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotTooManyFolders, folder.Detail),
        DiskSnapshotReasons.NoSnapshots or DiskSnapshotReasons.Network or DiskSnapshotReasons.Fuse when folder.Filesystem.Length > 0 => string.Format(CultureInfo.CurrentCulture, Text.FolderSnapshotLive, folder.Filesystem),
        _ => Text.FolderSnapshotNotPossible,
    };

    private static string SkippedGroupText(string reason) => reason switch
    {
        DiskSnapshotReasons.Network => Text.SettingsDiskSnapshotsSkippedNetwork,
        DiskSnapshotReasons.Fuse => Text.SettingsDiskSnapshotsSkippedFuse,
        _ => Text.SettingsDiskSnapshotsSkippedUnread,
    };

    private static string? PoolPercent(string detail) => PercentPattern().Match(detail) is { Success: true } match ? match.Groups[1].Value : null;

    private static List<DiskSnapshotUnit> NotBackedUp(IEnumerable<DiskSnapshotUnit> units, IReadOnlyList<string> folders, IReadOnlyList<string> excludes)
    {
        var kept = new List<DiskSnapshotUnit>();
        foreach (var unit in units.Where(unit => unit.Source == DiskSnapshotSource.Skipped))
        {
            if (folders.Any(folder => Style.PathEquals(folder, unit.Path)) || Exclusions.IsExcluded(unit.Path, excludes, Style)) continue;
            if (kept.Any(seen => Style.PathEquals(seen.Path, unit.Path))) continue;
            kept.Add(unit);
        }

        return kept;
    }

    private DiskSnapshotFallback? RunFallback =>
        model.Config.LastDiskSnapshotFallback is { } fallback && fallback.AppliesTo(model.Config) ? fallback : null;

    private bool CanOfferNotice(int folderCount) =>
        !disposed && IsEnabled && folderCount > 0 && model.Config.DiskSnapshotsNoticeAcknowledgedAt is null;

    private void ModelChanged()
    {
        var now = model.Config;
        if (ReferenceEquals(now, watched)) return;
        var previous = watched;
        watched = now;
        var toggled = now.UsesDiskSnapshots != previous.UsesDiskSnapshots;
        var selectionChanged = toggled || !now.Folders.SequenceEqual(previous.Folders, StringComparer.Ordinal)
            || !now.Excludes.SequenceEqual(previous.Excludes, StringComparer.Ordinal);
        if (selectionChanged) unavailable = false;

        var fallbackChanged = now.LastDiskSnapshotFallback != previous.LastDiskSnapshotFallback;
        if (selectionChanged || fallbackChanged || now.DiskSnapshotsNoticeAcknowledgedAt != previous.DiskSnapshotsNoticeAcknowledgedAt)
        {
            OnPropertyChanged(nameof(ShowsNotice));
        }

        if (selectionChanged || fallbackChanged)
        {
            OnPropertyChanged(nameof(ShowsHelperProblem));
            OnPropertyChanged(nameof(HelperProblem));
        }

        var recheckProbe = (unavailable || applied != requested) && !ReferenceEquals(now.LastRun, previous.LastRun)
            && now.LastRun?.Status is BackupStatus.Complete or BackupStatus.Warn;
        var probeFallback = fallbackChanged && (now.LastDiskSnapshotFallback is not null || HelperIsBroken);
        if (!selectionChanged && !probeFallback && !recheckProbe) return;
        if (toggled)
        {
            OnPropertyChanged(nameof(IsEnabled));
            OnPropertyChanged(nameof(CanToggle));
        }

        Refresh();
    }

    private async Task ReadAfterPauseAsync(long request, List<string> folders, List<string> excludes, bool enabled)
    {
        var cancellation = stopping.Token;
        try
        {
            await delay(Debounce, cancellation).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return;
        }

        if (request != Volatile.Read(ref requested)) return;
        model.Post(() => IsProbing = !disposed);
        var reading = await Task.Run(() => ReadAsync(folders, enabled, cancellation), CancellationToken.None).ConfigureAwait(false);
        model.Post(() =>
        {
            if (disposed || request != requested) return;
            applied = request;
            Apply(reading, folders, excludes);
        });
    }

    private async Task<Reading> ReadAsync(IReadOnlyList<string> folders, bool enabled, CancellationToken cancellation, bool useProbeDeadline = true)
    {
        var helper = SnapshotHelperState.Ready;
        var detail = string.Empty;
        var most = DiskSnapshotCapacity.MostFolders(snapshots);
        IReadOnlyList<DiskSnapshotProbe>? probes = null;
        var foldersTimedOut = false;
        try
        {
            var (probed, timedOut) = useProbeDeadline
                ? await ProbeFoldersAsync(folders, cancellation).ConfigureAwait(false)
                : (await snapshots.ProbeAsync(folders, cancellation).ConfigureAwait(false), false);
            foldersTimedOut = timedOut;
            probes = enabled && probed is not null ? ReadLiveBeyond(probed, most) : null;
        }
        catch (DiskSnapshotsUnavailableException unavailable)
        {
            helper = unavailable.Code switch
            {
                DiskSnapshotFailures.HelperMissing => SnapshotHelperState.Missing,
                DiskSnapshotFailures.HelperOutdated => SnapshotHelperState.Outdated,
                DiskSnapshotFailures.Unsupported => SnapshotHelperState.Unsupported,
                _ => SnapshotHelperState.Failing,
            };
            detail = unavailable.Message;
        }
        catch (DiskSnapshotBackupRefusedException refused) when (!refused.IsBusy)
        {
            helper = SnapshotHelperState.Failing;
            detail = refused.Message;
        }
        catch (Exception error) when (error is DiskSnapshotBackupRefusedException or DiskSnapshotBackupLostException or OperationCanceledException)
        {
        }

        IReadOnlyList<DiskSnapshotUnit> skipped = [];
        try
        {
            skipped = await mounts.FindAsync(folders, cancellation).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
        }

        return new Reading(helper, detail, probes, skipped, enabled && helper == SnapshotHelperState.Ready && folders.Count > most, most, foldersTimedOut);
    }

    private async Task<(IReadOnlyList<DiskSnapshotProbe>? Probes, bool TimedOut)> ProbeFoldersAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
    {
        using var bounded = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        bounded.CancelAfter(probeLimit);
        try
        {
            return (await snapshots.ProbeAsync(folders, bounded.Token).ConfigureAwait(false), false);
        }
        catch (OperationCanceledException) when (bounded.IsCancellationRequested && !cancellation.IsCancellationRequested)
        {
            await snapshots.ProbeAsync([], cancellation).ConfigureAwait(false);
            return (null, true);
        }
    }

    private void Apply(Reading reading, IReadOnlyList<string> folders, IReadOnlyList<string> excludes)
    {
        var home = model.Home;
        var next = new Dictionary<string, IReadOnlyList<SnapshotLine>>(StringComparer.Ordinal);
        for (var index = 0; index < folders.Count; index++)
        {
            next[folders[index]] = Lines(folders[index], reading.Probes is { } probes && index < probes.Count ? probes[index] : null, reading.Skipped, folders, excludes, home);
        }

        lines = next;
        failure = reading.Detail;
        mostFolders = reading.MostFolders;
        Helper = reading.Helper;
        IsOverCapacity = reading.OverCapacity;
        var groups = GroupsOf(reading.Probes, reading.Skipped, folders, excludes);
        unavailable = IsEnabled && reading.IsUnavailable(groups, folders.Count);
        OnPropertyChanged(nameof(CanToggle));
        OnPropertyChanged(nameof(ShowsHelperProblem));
        OnPropertyChanged(nameof(HelperProblem));
        OnPropertyChanged(nameof(ShowsNotice));
        if (!SameGroups(groups, Groups))
        {
            Groups = groups;
        }

        IsProbing = false;
        HasRead = true;
        Revision++;
    }

    private static bool SameGroups(IReadOnlyList<SnapshotSourceGroup> first, IReadOnlyList<SnapshotSourceGroup> second) =>
        first.Count == second.Count && first.Zip(second).All(pair => pair.First.Filesystem == pair.Second.Filesystem && pair.First.Kind == pair.Second.Kind && pair.First.Status == pair.Second.Status && pair.First.Folders.SequenceEqual(pair.Second.Folders, StringComparer.Ordinal));

    [GeneratedRegex("([0-9]+)%")]
    private static partial Regex PercentPattern();

    private sealed record Reading(SnapshotHelperState Helper, string Detail, IReadOnlyList<DiskSnapshotProbe>? Probes, IReadOnlyList<DiskSnapshotUnit> Skipped, bool OverCapacity, int MostFolders, bool FoldersTimedOut)
    {
        public bool IsUnavailable(IReadOnlyList<SnapshotSourceGroup> groups, int folderCount) =>
            folderCount > 0 && (Helper != SnapshotHelperState.Ready || OverCapacity || FoldersTimedOut
                || (Probes is not null && groups.All(group => group.Kind != SnapshotLineKind.Snapshot)));
    }
}
