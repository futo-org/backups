using System.Globalization;
using System.Text;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Engine;

internal sealed record DiskSnapshotPlan(IReadOnlyList<DiskSnapshotProbe> Probes)
{
    public string? Tag(IReadOnlyList<string> excludes, PathStyle style) => TagFor(Probes.Select(probe => probe.Folder), Probes.SelectMany(probe => probe.Nested), excludes, style);

    public static string? TagFor(IEnumerable<DiskSnapshotUnit> folders, IEnumerable<DiskSnapshotUnit> nested, IReadOnlyList<string> excludes, PathStyle style)
    {
        var read = folders.Concat(nested.Where(unit => !Exclusions.IsExcluded(unit.Path, excludes, style))).Where(unit => unit.Source != DiskSnapshotSource.Skipped).ToList();
        if (read.Count > 0 && read.All(unit => unit.Source == DiskSnapshotSource.Snapshot)) return DiskSnapshotTags.Full;
        return read.Any(unit => unit.Source == DiskSnapshotSource.Snapshot) ? DiskSnapshotTags.Partial : null;
    }

    public IReadOnlyList<DiskSnapshotUnit> Skipped => Probes.SelectMany(probe => probe.Nested).Where(unit => unit.Source == DiskSnapshotSource.Skipped).ToList();

    public static List<DiskSnapshotUnit> NotBackedUp(IEnumerable<DiskSnapshotUnit> skipped, IEnumerable<string> readFolders, IReadOnlyList<string> excludes, PathStyle style)
    {
        var read = readFolders.ToList();
        var units = new List<DiskSnapshotUnit>();
        foreach (var unit in skipped)
        {
            if (read.Any(folder => style.PathEquals(unit.Path, folder)) || Exclusions.IsExcluded(unit.Path, excludes, style)) continue;
            if (units.Any(seen => style.PathEquals(seen.Path, unit.Path))) continue;
            units.Add(unit);
        }

        return units;
    }

    public static List<string> Excluding(IReadOnlyList<string> excludes, IEnumerable<DiskSnapshotUnit> skipped, IReadOnlyList<string> folders, PathStyle style)
    {
        var units = skipped.ToList();
        var aroundChosen = new List<string>();
        foreach (var unit in units)
        {
            var chosen = folders.Where(folder => style.IsStrictlyUnder(unit.Path, folder)).ToList();
            if (chosen.Count == 0) continue;
            aroundChosen.Add(Exclusions.PatternForPath(style.TrimTrailingSeparators(unit.Path), style) + style.Separator + "*");
            aroundChosen.AddRange(chosen.Select(folder => "!" + Exclusions.PatternForPath(folder, style)));
        }

        var literal = units.Where(unit => !folders.Any(folder => style.IsStrictlyUnder(unit.Path, folder))).Select(unit => unit.Path).ToList();
        return Exclusions.Excluding(literal, [.. aroundChosen, .. excludes], style);
    }

    public static List<BackupWarning> Warnings(IEnumerable<DiskSnapshotUnit> skipped) =>
        skipped.Select(unit => new BackupWarning(unit.Path, string.Format(CultureInfo.CurrentCulture, SkippedText(unit.Reason), unit.Path))).ToList();

    private static string SkippedText(string reason) => reason switch
    {
        DiskSnapshotReasons.Network => Text.FolderSnapshotSkipped,
        DiskSnapshotReasons.Fuse => Text.FolderSnapshotSkippedFuse,
        _ => Text.FolderSnapshotSkippedUnread,
    };
}

internal sealed class DiskSnapshotRestic(
    IDiskSnapshotBackups backups, IReadOnlyList<string> folders, IReadOnlyList<string> writable, IReadOnlyDictionary<string, string> environment, Action onCleanupStarted) : IResticExecuting
{
    private volatile bool cleaningUp;

    public DiskSnapshotRun? Run { get; private set; }

    public bool IsCleaningUp => cleaningUp;

    public async Task<ResticResult> RunAsync(ResticInvocation invocation, Action<string>? onLine = null, CancellationToken cancellation = default)
    {
        var gate = new Lock();
        var stdout = new StringBuilder();
        var stderr = new StringBuilder();
        var variables = new Dictionary<string, string>(environment);
        foreach (var (name, value) in invocation.Environment)
        {
            variables[name] = value;
        }

        var run = await backups.BackUpAsync(
            new DiskSnapshotRequest(
                folders,
                writable,
                invocation.Arguments,
                variables,
                line =>
                {
                    if (invocation.RetainsStdout)
                    {
                        lock (gate)
                        {
                            stdout.AppendLine(line);
                        }
                    }

                    onLine?.Invoke(line);
                },
                line =>
                {
                    lock (gate)
                    {
                        stderr.AppendLine(line);
                    }
                },
                () =>
                {
                    cleaningUp = true;
                    onCleanupStarted();
                }),
            cancellation);
        if (cancellation.IsCancellationRequested && run.ExitCode is not (ResticExitCode.Success or ResticExitCode.CouldNotReadSource))
        {
            throw new OperationCanceledException(cancellation);
        }

        Run = run;
        lock (gate)
        {
            return new ResticResult(run.ExitCode, stdout.ToString(), stderr.ToString());
        }
    }
}
