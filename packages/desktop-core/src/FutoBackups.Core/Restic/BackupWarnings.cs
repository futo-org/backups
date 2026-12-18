using System.Globalization;
using System.Text.Json.Serialization;

using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Restic;

public sealed record BackupWarning(
    [property: JsonPropertyName("path")] string Path,
    [property: JsonPropertyName("reason")] string Reason);

public sealed record BackupWarnings(
    [property: JsonPropertyName("items")] IReadOnlyList<BackupWarning> Items,
    [property: JsonPropertyName("total")] int Total,
    [property: JsonPropertyName("skippedFolders"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] int SkippedFolders = 0)
{
    public const int ItemLimit = 500;

    public static readonly BackupWarnings None = new([], 0);

    public bool IsTruncated => Total > Items.Count;

    public string? Summary => (Total, Share) switch
    {
        (0, _) => null,
        (_, SkippedFolderShare.All) => string.Format(CultureInfo.CurrentCulture, Text.StatusFoldersNotBackedUp, Total),
        (_, SkippedFolderShare.Some) => string.Format(CultureInfo.CurrentCulture, Text.StatusItemsNotBackedUp, Total),
        (1, _) => Text.StatusCouldNotBackUpOneFile,
        _ => string.Format(CultureInfo.CurrentCulture, Text.StatusCouldNotBackUpFiles, Total),
    };

    public string Headline => (Total, Share) switch
    {
        (1, SkippedFolderShare.All) => Text.StatusHeadlineOneFolderNotBackedUp,
        (_, SkippedFolderShare.All) => string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineFoldersNotBackedUp, Total),
        (_, SkippedFolderShare.Some) => string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineItemsNotBackedUp, Total),
        (1, _) => Text.StatusHeadlineOneFile,
        _ => string.Format(CultureInfo.CurrentCulture, Text.StatusHeadlineFiles, Total),
    };

    public string Intro => Share switch
    {
        SkippedFolderShare.All => Text.OverviewWarningsIntroSkipped,
        SkippedFolderShare.Some => Text.OverviewWarningsIntroMixed,
        _ => Text.OverviewWarningsIntro,
    };

    public string ListTitle => IsTruncated ? string.Format(CultureInfo.CurrentCulture, Text.StatusShowingFirstOf, Items.Count, Total) : string.Format(CultureInfo.CurrentCulture, Text.StatusAllCount, Total);

    public string ListText() => string.Join('\n', Items.Select(item => $"{EscapingLineBreaks(item.Path)}: {EscapingLineBreaks(item.Reason)}"));

    internal static string EscapingLineBreaks(string text) => text.Replace("\n", "\\n").Replace("\r", "\\r");

    public static BackupWarnings Merging(IReadOnlyList<BackupWarnings> all, PathStyle style)
    {
        if (all is [var only]) return only;
        var items = all.SelectMany(warnings => warnings.Items).DistinctBy(item => item.Path, style.Comparer).ToList();
        var repeated = all.Sum(warnings => warnings.Items.Count) - items.Count;
        return new BackupWarnings([.. items.Take(ItemLimit)], all.Sum(warnings => warnings.Total) - repeated, all.Max(warnings => warnings.SkippedFolders));
    }

    public static BackupWarnings Collect(string stderr, PathStyle style, int limit = ItemLimit)
    {
        var collector = new Collector(limit, style);
        foreach (var problem in ResticOutput.ItemProblems(stderr))
        {
            collector.Add(problem.Item, Reason(problem), problem.DuringScan);
        }

        return collector.Warnings;
    }

    private SkippedFolderShare Share => SkippedFolders switch
    {
        <= 0 => SkippedFolderShare.None,
        var skipped when skipped >= Total => SkippedFolderShare.All,
        _ => SkippedFolderShare.Some,
    };

    private static string Reason(ResticItemProblem problem) => problem.Kind switch
    {
        ResticProblemKind.Missing => Text.StatusDoesNotExist,
        ResticProblemKind.Inaccessible => Text.StatusCannotBeAccessed,
        _ when problem.Message.Length == 0 => problem.Message,
        _ => char.ToUpperInvariant(problem.Message[0]) + problem.Message[1..],
    };

    private enum SkippedFolderShare
    {
        None,
        Some,
        All,
    }

    private sealed class Collector(int limit, PathStyle style)
    {
        private readonly List<BackupWarning> items = [];
        private readonly HashSet<string> seen = new(style.Comparer);
        private readonly Dictionary<string, int> scanReasonIndices = new(style.Comparer);
        private int total;

        public BackupWarnings Warnings => new(items.ToList(), total);

        public void Add(string path, string reason, bool duringScan)
        {
            if (!seen.Add(path))
            {
                if (!duringScan && scanReasonIndices.Remove(path, out var index))
                {
                    items[index] = items[index] with { Reason = reason };
                }

                return;
            }

            total++;
            if (items.Count >= limit) return;
            if (duringScan)
            {
                scanReasonIndices[path] = items.Count;
            }

            items.Add(new BackupWarning(path, reason));
        }
    }
}
