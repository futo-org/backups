using System.Text;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Engine;

internal sealed record DiskSnapshotPlan(IReadOnlyList<DiskSnapshotProbe> Probes)
{
    public string? Tag(IReadOnlyList<string> excludes, PathStyle style) => TagFor(Probes.Select(probe => probe.Folder), Probes.SelectMany(probe => probe.Nested), excludes, style);

    public IEnumerable<DiskSnapshotUnit> Units => Probes.SelectMany(probe => probe.Nested.Prepend(probe.Folder));

    public static string? TagFor(IEnumerable<DiskSnapshotUnit> folders, IEnumerable<DiskSnapshotUnit> nested, IReadOnlyList<string> excludes, PathStyle style)
    {
        var read = InScope(folders, nested, excludes, style).Where(unit => unit.Source != DiskSnapshotSource.Skipped).ToList();
        if (read.Count > 0 && read.All(unit => unit.Source == DiskSnapshotSource.Snapshot)) return DiskSnapshotTags.Full;
        return read.Any(unit => unit.Source == DiskSnapshotSource.Snapshot) ? DiskSnapshotTags.Partial : null;
    }

    public static IEnumerable<DiskSnapshotUnit> InScope(IEnumerable<DiskSnapshotUnit> folders, IEnumerable<DiskSnapshotUnit> nested, IReadOnlyList<string> excludes, PathStyle style)
    {
        var roots = folders.ToList();
        var paths = roots.Select(unit => NormalizeUnitPath(unit.Path, style)).ToList();
        return roots.Concat(nested.Where(unit => InScope(unit.Path, paths, excludes, style)));
    }

    public static string NormalizeUnitPath(string path, PathStyle style) =>
        style.HasDriveLetters ? path : style.TrimTrailingSeparators(path);

    private static bool InScope(string path, IReadOnlyList<string> folders, IReadOnlyList<string> excludes, PathStyle style)
    {
        var normalized = NormalizeUnitPath(path, style);
        return folders.Any(folder => style.PathEquals(folder, normalized))
            || (folders.Any(folder => style.IsStrictlyUnder(folder, normalized)) && !Exclusions.IsExcluded(normalized, excludes, style));
    }

    public static DiskSnapshotsWorked? KeepInScope(DiskSnapshotsWorked? worked, IReadOnlyList<string> folders, IReadOnlyList<string> excludes, PathStyle style)
    {
        if (worked?.Units is not { Count: > 0 }) return null;

        var paths = folders.Select(folder => NormalizeUnitPath(folder, style)).ToList();
        var units = worked.Units.Where(path => InScope(path, paths, excludes, style)).ToList();
        return units.Count > 0 ? worked with { Units = units } : null;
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
        var literal = units.Where(unit => !folders.Any(folder => style.IsStrictlyUnder(unit.Path, folder))).Select(unit => unit.Path).ToList();
        var outside = units.SelectMany(unit => OutsideChosen(style.TrimTrailingSeparators(unit.Path), folders.Where(folder => style.IsStrictlyUnder(unit.Path, folder)).Select(style.TrimTrailingSeparators).ToList(), style)).ToList();
        return Exclusions.Excluding(literal, [.. excludes, .. outside], style);
    }

    public static List<BackupWarning> Warnings(IEnumerable<DiskSnapshotUnit> skipped) => skipped.Select(DiskSnapshotReasons.Warning).ToList();

    public static int SkippedEveryRun(IEnumerable<DiskSnapshotUnit> skipped) => skipped.Count(unit => DiskSnapshotReasons.IsSkippedEveryRun(unit.Reason));

    public string? SkippedHolding(IEnumerable<string> paths, PathStyle style) =>
        paths.FirstOrDefault(path => Skipped.Any(unit => style.IsSameOrUnder(style.TrimTrailingSeparators(unit.Path), style.TrimTrailingSeparators(path))));

    private static IEnumerable<string> OutsideChosen(string directory, IReadOnlyList<string> chosen, PathStyle style)
    {
        if (chosen.Count == 0 || chosen.Any(folder => style.PathEquals(folder, directory))) yield break;
        var inside = style.IsSeparator(directory[^1]) ? directory : directory + style.Separator;
        var names = chosen.Select(folder => FirstName(folder[inside.Length..], style)).Distinct(StringComparer.Ordinal).ToList();
        foreach (var pattern in OtherNames(Exclusions.PatternForPath(inside, style), names, string.Empty, style))
        {
            yield return pattern;
        }

        foreach (var name in names)
        {
            var child = inside + name;
            foreach (var pattern in OutsideChosen(child, chosen.Where(folder => style.IsSameOrUnder(child, folder)).ToList(), style))
            {
                yield return pattern;
            }
        }
    }

    private static string FirstName(string relative, PathStyle style)
    {
        var end = relative.AsSpan().IndexOfAny(style.Separator, style.AlternateSeparator);
        return end < 0 ? relative : relative[..end];
    }

    private static IEnumerable<string> OtherNames(string parent, IReadOnlyList<string> names, string prefix, PathStyle style)
    {
        var start = parent + Exclusions.PatternForPath(prefix, style);
        if (prefix is not ("" or "." or "..") && !names.Contains(prefix, StringComparer.Ordinal)) yield return start;
        var next = names.Where(name => name.Length > prefix.Length && name.StartsWith(prefix, StringComparison.Ordinal)).Select(name => Rune.GetRuneAt(name, prefix.Length)).Distinct().ToList();
        yield return next.Count == 0 ? start + "?*" : start + "[^" + string.Concat(next.Select(ClassLiteral)) + "]*";
        foreach (var rune in next)
        {
            foreach (var pattern in OtherNames(parent, names, prefix + rune, style))
            {
                yield return pattern;
            }
        }
    }

    private static string ClassLiteral(Rune rune) => rune.Value is '\\' or '-' or ']' ? "\\" + rune : rune.ToString();
}

internal sealed class ExcludeFile(string name) : IDisposable
{
    public string Name => name;

    // A leftover file only lists exclude patterns, in a folder that backups skip
    public void Dispose()
    {
        try
        {
            File.Delete(name);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
        }
    }
}

internal sealed class DiskSnapshotRestic(
    IDiskSnapshotBackups backups, IReadOnlyList<string> folders, IReadOnlyList<string> writable, IReadOnlyDictionary<string, string> environment, Action onCleanupStarted) : IResticExecuting
{
    private const string Empty = "FUTO_RESTIC_EXCLUDE_EMPTY";
    private const string CarriageReturn = "FUTO_RESTIC_EXCLUDE_CR";
    private const string LineFeed = "FUTO_RESTIC_EXCLUDE_LF";

    // Linux guarantees arguments and the environment 128 KiB between them whatever the stack limit, so half leaves the environment room
    private const int ArgumentBudget = 64 * 1024;

    // restic reads exclude files with a bufio.Scanner, whose 64 KiB buffer holds each line with its line ending
    private const int MostExcludeLineBytes = 64 * 1024;

    private volatile bool cleaningUp;

    public DiskSnapshotRun? Run { get; private set; }

    public bool IsCleaningUp => cleaningUp;

    // Closed before restic reads it: Windows refuses other readers while a delete-on-close handle is open
    public static async Task<ExcludeFile> WriteExcludeFileAsync(IReadOnlyList<string> excludes, string directory, CancellationToken cancellation)
    {
        var path = Path.Combine(directory, Path.GetRandomFileName());
        ExcludeFile? excludeFile = null;
        try
        {
            var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            excludeFile = new ExcludeFile(path);
            await using (var writer = new StreamWriter(file))
            {
                foreach (var pattern in excludes)
                {
                    await writer.WriteLineAsync(ExcludeLine(pattern).AsMemory(), cancellation);
                }
            }

            return excludeFile;
        }
        catch
        {
            excludeFile?.Dispose();
            throw;
        }
    }

    public static async Task<ExcludeFile> WriteSnapshotExcludeFileAsync(IReadOnlyList<string> excludes, string directory, CancellationToken cancellation)
    {
        try
        {
            return await WriteExcludeFileAsync(excludes, directory, cancellation);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new DiskSnapshotsUnavailableException(DiskSnapshotFailures.CreateFailed, error.Message, error);
        }
    }

    public static bool IsWithinArgumentBudget(ResticInvocation command) => command.Arguments.Sum(argument => Encoding.UTF8.GetByteCount(argument) + 1) <= ArgumentBudget;

    public static bool CanExcludeFileHold(string pattern) => Encoding.UTF8.GetByteCount(ExcludeLine(pattern)) + Environment.NewLine.Length <= MostExcludeLineBytes;

    // restic applies --exclude arguments before an exclude file's lines, and a negated pattern takes back only what comes before it,
    // so a pattern too long for a line moves to the arguments along with everything up to the last negation before it
    public static (List<string> Lines, List<string> Arguments) SplitExcludes(IReadOnlyList<string> excludes)
    {
        var patterns = excludes.ToList();
        var lastTooLong = patterns.FindLastIndex(pattern => !CanExcludeFileHold(pattern));
        if (lastTooLong < 0) return (patterns, []);
        var lastNegation = patterns.FindLastIndex(lastTooLong, pattern => pattern.StartsWith('!'));
        var lines = new List<string>();
        var arguments = new List<string>();
        for (var index = 0; index < patterns.Count; index++)
        {
            (index <= lastNegation || !CanExcludeFileHold(patterns[index]) ? arguments : lines).Add(patterns[index]);
        }

        return (lines, arguments);
    }

    public static ResticInvocation WithExcludeFile(ResticInvocation command, string file, PathStyle style)
    {
        var flag = style.IgnoresCase ? "--iexclude-file" : "--exclude-file";
        var variables = new Dictionary<string, string>(command.Environment)
        {
            [Empty] = string.Empty,
            [CarriageReturn] = "\r",
            [LineFeed] = "\n",
        };
        return command with { Arguments = [command.Arguments[0], flag, file, .. command.Arguments.Skip(1)], Environment = variables };
    }

    private static string ExcludeLine(string pattern) =>
        Expansion(Empty) + pattern.Replace("$", "$$").Replace("\r", Expansion(CarriageReturn)).Replace("\n", Expansion(LineFeed)) + Expansion(Empty);

    private static string Expansion(string variable) => "${" + variable + "}";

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
                })
            {
                Kill = invocation.Kill,
            },
            cancellation);
        Run = run;
        if (cancellation.IsCancellationRequested && run.ExitCode is not (ResticExitCode.Success or ResticExitCode.CouldNotReadSource))
        {
            throw new OperationCanceledException(cancellation);
        }

        lock (gate)
        {
            return new ResticResult(run.ExitCode, stdout.ToString(), stderr.ToString());
        }
    }
}
