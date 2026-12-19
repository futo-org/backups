using System.Text;

using FutoBackups.Core.Restic;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Engine;

public sealed record RestoreItem(string SnapshotPath, string Target);

public abstract record RestoreBatch
{
    public sealed record Folder(RestoreItem Item) : RestoreBatch;

    public sealed record Children(IReadOnlyList<SnapshotEntry> Entries, string Parent) : RestoreBatch;

    public string Name(PathStyle style) => this switch
    {
        Folder folder => style.FolderName(folder.Item.SnapshotPath),
        Children { Entries: [var only] } => only.Name,
        Children children => style.FolderName(children.Parent),
        _ => string.Empty,
    };
}

internal sealed class RestoredItems(PathStyle style)
{
    private readonly List<string> paths = [];
    private readonly HashSet<string> names = [];

    public IReadOnlyList<string> Paths => paths;

    public IReadOnlySet<string> Names => names;

    public void Add(string path)
    {
        paths.Add(path);
        names.Add(RestorePlan.NameKey(style.FolderName(path), style));
    }
}

public static class RestorePlan
{
    public const string StagingName = ".FUTO Backups Restore";
    public const string RootName = "Root";
    public const int MaxNameLength = 255;
    public const int ArgumentBudget = 24 * 1024;

    public static IReadOnlyList<RestoreItem> Items(IReadOnlyList<string> snapshotPaths, string target, PathStyle style, Func<string, bool>? exists = null)
    {
        exists ??= path => Path.Exists(path);
        var taken = new HashSet<string>();
        return snapshotPaths.Select(path =>
        {
            var baseName = BaseName(path, style);
            var name = baseName;
            var suffix = 2;
            while (taken.Contains(NameKey(name, style)) || exists(style.Combine(target, name)))
            {
                name = NumberedName(baseName, suffix++, false, style);
            }

            taken.Add(NameKey(name, style));
            return new RestoreItem(style.ToTreePath(path), style.Combine(target, name));
        }).ToList();
    }

    public static string ClaimTarget(RestoreItem item, IReadOnlySet<string> taken, PathStyle style, Func<string, bool> createDirectory)
    {
        var parent = style.Parent(item.Target)!;
        var baseName = BaseName(item.SnapshotPath, style);
        var name = style.FolderName(item.Target);
        var suffix = 2;
        while (true)
        {
            var candidate = style.Combine(parent, name);
            if (!taken.Contains(NameKey(name, style)) && createDirectory(candidate)) return candidate;
            name = NumberedName(baseName, suffix++, false, style);
        }
    }

    public static IReadOnlyList<RestoreBatch> Batches(IReadOnlyList<SnapshotEntry> entries, string target, PathStyle style, int argumentBudget = ArgumentBudget)
    {
        var slots = new List<RestoreBatch>();
        var groups = new Dictionary<string, List<SnapshotEntry>>();
        foreach (var entry in entries)
        {
            if (entry.ParentPath is not { } parent || (parent == ResticTreePath.Root && entry.IsDirectory))
            {
                slots.Add(new RestoreBatch.Folder(new RestoreItem(entry.Path, style.Combine(target, BaseName(entry.Path, style)))));
                continue;
            }

            if (!groups.TryGetValue(parent, out var group))
            {
                group = [];
                groups[parent] = group;
                slots.Add(new RestoreBatch.Children([], parent));
            }

            group.Add(entry);
        }

        return slots.SelectMany(slot => slot is RestoreBatch.Children children
            ? StagingGroups(groups[children.Parent], argumentBudget).Select(group => (RestoreBatch)new RestoreBatch.Children(group, children.Parent))
            : [slot]).ToList();
    }

    private static List<List<SnapshotEntry>> StagingGroups(List<SnapshotEntry> children, int argumentBudget)
    {
        var groups = new List<List<SnapshotEntry>>();
        var current = new List<SnapshotEntry>();
        var names = new HashSet<string>();
        var bytes = 0;
        foreach (var child in children)
        {
            var size = "--include".Length + 3 + RestoreCommand.LiteralPattern(child.Name).Length * 2;
            // The destination may ignore case even on Unix (FAT, exFAT), so one staging folder never holds names differing only in case.
            if (current.Count > 0 && (names.Contains(child.Name.ToLowerInvariant()) || bytes + size > argumentBudget))
            {
                groups.Add(current);
                current = [];
                names = [];
                bytes = 0;
            }

            current.Add(child);
            names.Add(child.Name.ToLowerInvariant());
            bytes += size;
        }

        if (current.Count > 0)
        {
            groups.Add(current);
        }

        return groups;
    }

    public static string ClaimName(SnapshotEntry entry, string target, IReadOnlySet<string> taken, PathStyle style, Func<string, bool> place)
    {
        for (var number = 1; ; number++)
        {
            var name = NumberedName(entry.Name, number, !entry.IsDirectory, style);
            var candidate = style.Combine(target, name);
            if (!taken.Contains(NameKey(name, style)) && place(candidate)) return candidate;
        }
    }

    public static string ClaimStaging(string target, IReadOnlySet<string> restoring, PathStyle style, Func<string, bool> createDirectory)
    {
        for (var number = 1; ; number++)
        {
            var name = NumberedName(StagingName, number, false, style);
            var candidate = style.Combine(target, name);
            if (!restoring.Contains(NameKey(name, style)) && createDirectory(candidate))
            {
                File.SetAttributes(candidate, File.GetAttributes(candidate) | FileAttributes.Hidden);
                return candidate;
            }
        }
    }

    internal static string NumberedName(string name, int number, bool keepingExtension, PathStyle style)
    {
        if (number <= 1) return name;
        var extension = Path.GetExtension(name);
        var numbering = $" {number}";
        var keepsExtension = keepingExtension && extension.Length > 1 && NameLength(numbering + extension, style) < MaxNameLength;
        var stem = keepsExtension ? name[..^extension.Length] : name;
        var suffix = keepsExtension ? numbering + extension : numbering;
        while (stem.Length > 0 && NameLength(stem + suffix, style) > MaxNameLength)
        {
            Rune.DecodeLastFromUtf16(stem, out _, out var width);
            stem = stem[..^width];
        }

        return stem + suffix;
    }

    private static int NameLength(string name, PathStyle style) =>
        style.HasDriveLetters ? name.Normalize(NormalizationForm.FormD).Length : Encoding.UTF8.GetByteCount(name);

    internal static string NameKey(string name, PathStyle style) => style.IgnoresCase ? name.ToLowerInvariant() : name;

    private static string BaseName(string path, PathStyle style)
    {
        var name = style.FolderName(path);
        if (name.All(style.IsSeparator)) return RootName;
        return style.HasDriveLetters ? name.TrimEnd(':') : name;
    }

    public static bool CreateDirectoryExclusively(string path)
    {
        if (Path.Exists(path)) return false;
        Directory.CreateDirectory(path);
        return true;
    }

    public static bool MoveExclusively(string source, string destination)
    {
        if (Path.Exists(destination)) return false;
        if (Directory.Exists(source))
        {
            Directory.Move(source, destination);
        }
        else
        {
            File.Move(source, destination, false);
        }

        return true;
    }

    public static void RemoveStaging(string path)
    {
        if (Directory.Exists(path))
        {
            Directory.Delete(path, true);
        }
    }
}
