using FutoBackups.Core.Models;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Cli.Host;

internal sealed partial class BackupOperations
{
    public async Task<IReadOnlyList<Snapshot>> SnapshotsAsync(CancellationToken cancellation)
    {
        RequireSession();
        cancellation.ThrowIfCancellationRequested();
        await model.RefreshSnapshotsAsync(cancellation);
        cancellation.ThrowIfCancellationRequested();
        RequireSession();
        if (model.SnapshotsLoad != SnapshotsLoad.Loaded)
        {
            throw CommandFailure.Failed(Message(model.SnapshotsError ?? Text.CliSnapshotListFailed));
        }

        return model.Snapshots;
    }

    private async Task<Snapshot> ResolveAsync(string id, CancellationToken cancellation)
    {
        var snapshots = await SnapshotsAsync(cancellation);
        if (id == Syntax.Verbs.Latest) return snapshots.MaxBy(snapshot => snapshot.Time) ?? throw Missing(Text.HistoryNoSnapshots);
        if (string.IsNullOrWhiteSpace(id)) throw CommandFailure.Usage(Text.CliSnapshotRequired);
        var matches = snapshots.Where(snapshot => snapshot.Id.StartsWith(id, StringComparison.OrdinalIgnoreCase)).Take(2).ToArray();
        return matches switch
        {
            [] => throw Missing(Text.CliSnapshotNotFound),
            [var match] => match,
            _ => throw CommandFailure.Usage(Text.CliSnapshotAmbiguous),
        };
    }

    public async Task<IReadOnlyList<SnapshotEntry>> ListAsync(string id, string? path, CancellationToken cancellation)
    {
        var snapshot = await ResolveAsync(id, cancellation);
        if (path is null) return SnapshotListing.Roots(snapshot.Paths, model.Desktop.PathStyle);
        var directory = TreePath(path);
        if (directory != ResticTreePath.Root)
        {
            var entry = await FindAsync(snapshot, directory, cancellation);
            if (!entry.IsDirectory) throw Missing(Text.CliFolderNotFound);
        }

        return await ListDirectoryAsync(snapshot, directory, cancellation);
    }

    public async Task<CompletedOperation> RestoreAsync(string id, string target, IReadOnlyList<string> paths, Action<OperationProgress> progress, CancellationToken cancellation)
    {
        if (!Path.IsPathFullyQualified(target) || !Directory.Exists(target)) throw CommandFailure.Usage(Text.CliRestoreTarget);
        var snapshot = await ResolveAsync(id, cancellation);
        var selection = await ResolveSelectionAsync(snapshot, paths, cancellation);

        RequireSession();
        if (!model.CanRestore) throw Busy();
        return await TrackAsync(RunKind.Restore, () =>
        {
            if (paths.Count == 0) model.RestoreSnapshot(snapshot, target);
            else model.RestoreSelection(snapshot, selection, target);
        }, progress, cancellation);
    }

    private async Task<IReadOnlyList<SnapshotEntry>> ResolveSelectionAsync(Snapshot snapshot, IReadOnlyList<string> paths, CancellationToken cancellation)
    {
        var entries = new List<SnapshotEntry>();
        var selected = paths.Select(TreePath).Distinct(StringComparer.Ordinal).ToArray();
        foreach (var group in selected.GroupBy(ResticTreePath.Parent))
        {
            var children = group.Key is { } parent
                ? await ListDirectoryAsync(snapshot, parent, cancellation)
                : SnapshotListing.Roots(snapshot.Paths, model.Desktop.PathStyle);
            var byPath = children.ToDictionary(child => child.Path, StringComparer.Ordinal);
            foreach (var path in group)
            {
                if (!byPath.TryGetValue(path, out var entry)) throw Missing(Text.CliSnapshotPathNotFound);
                entries.Add(entry);
            }
        }

        var directories = entries.Where(entry => entry.IsDirectory).Select(entry => entry.Path).ToHashSet(StringComparer.Ordinal);
        return entries.Where(entry => !HasSelectedParent(entry)).ToArray();

        bool HasSelectedParent(SnapshotEntry entry)
        {
            for (var path = entry.ParentPath; path is not null; path = ResticTreePath.Parent(path))
            {
                if (directories.Contains(path)) return true;
            }

            return false;
        }
    }

    private async Task<SnapshotEntry> FindAsync(Snapshot snapshot, string path, CancellationToken cancellation)
    {
        var entries = ResticTreePath.Parent(path) is { } parent
            ? await ListDirectoryAsync(snapshot, parent, cancellation)
            : SnapshotListing.Roots(snapshot.Paths, model.Desktop.PathStyle);
        return entries.FirstOrDefault(entry => entry.Path == path) ?? throw Missing(Text.CliSnapshotPathNotFound);
    }

    private async Task<IReadOnlyList<SnapshotEntry>> ListDirectoryAsync(Snapshot snapshot, string path, CancellationToken cancellation)
    {
        try
        {
            return await model.ListDirectoryAsync(snapshot, path, cancellation);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            var detail = model.Describe(error);
            RequireSession();
            throw CommandFailure.Failed(Message(detail));
        }
    }

    private static string TreePath(string input)
    {
        if (!Path.IsPathFullyQualified(input) || input.Split('/').Any(part => part is "." or ".."))
        {
            throw CommandFailure.Usage(Text.CliSnapshotPath);
        }

        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(input));
    }
}
