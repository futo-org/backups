using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Host;

internal sealed partial class BackupOperations
{
    public void SetSchedule(Schedule schedule) => model.SetSchedule(schedule);
    public void Pause(bool paused) => model.SetSchedulePaused(paused);
    public void SetDiskSnapshots(bool enabled) => model.SetDiskSnapshots(enabled);
    public void SetReadConcurrency(int? count) => model.SetReadConcurrency(count);
    public void SetUploadConnections(int? count) => model.SetUploadConnections(count);

    public async Task SetThrottleAsync(Throttle throttle)
    {
        if (await model.SetThrottleAsync(_ => throttle) is { } error) throw CommandFailure.Storage(error);
    }

    public async Task SetRetentionAsync(SnapshotRetention retention, Func<SnapshotRetention, Task<bool>> confirm)
    {
        if (Config.IsWriteOnce) throw CommandFailure.Usage(Text.SettingsRetentionWriteOnce);
        if (retention.MayDeleteMoreThan(Config.SnapshotRetention) && !await confirm(retention))
        {
            throw CommandFailure.Input(Text.CliRetentionUnchanged);
        }

        if (await model.SetRetentionAsync(retention) is { } error) throw CommandFailure.Storage(error);
    }

    public async Task AddFoldersAsync(IEnumerable<string> paths)
    {
        var folders = new List<string>();
        foreach (var path in paths)
        {
            if (!Path.IsPathFullyQualified(path) || path.Any(char.IsControl)) throw CommandFailure.Usage(Text.CliAbsoluteFolder);
            string? reason = null;
            var accepted = await model.NormalizedFoldersAsync([Path.GetFullPath(path)], message => reason = message);
            if (accepted.Count == 0) throw CommandFailure.Usage(reason ?? Text.CliInvalidFolder);
            folders.AddRange(accepted);
        }

        model.AddNormalizedFolders(folders);
    }

    public void RemoveFolders(IEnumerable<string> paths)
    {
        var selected = paths.Select(path => Path.IsPathFullyQualified(path)
            ? Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)) : throw CommandFailure.Usage(Text.CliAbsoluteFolder)).ToHashSet(StringComparer.Ordinal);
        if (!selected.IsSubsetOf(Config.Folders)) throw Missing(Text.CliFolderNotFound);
        if (Config.Folders.All(selected.Contains)) throw CommandFailure.Usage(Text.FoldersKeepOne);
        foreach (var path in selected) model.RemoveFolder(path);
    }

    public void RestoreExcludes() => model.RestoreDefaultExclusions();

    private static string[] Patterns(IEnumerable<string> inputs) =>
        inputs.Select(BackupOptions.NormalizeExclusion).Distinct(StringComparer.Ordinal).ToArray();

    public async Task AddExclusionsAsync(IEnumerable<string> inputs)
    {
        var patterns = Patterns(inputs);
        foreach (var pattern in patterns)
        {
            if (Config.Excludes.Contains(pattern)) throw CommandFailure.Usage(Text.ErrorAlreadyExcluded);
            if (Exclusions.CoversAnyFolder(pattern, Config.Folders, model.Desktop.PathStyle))
            {
                throw CommandFailure.Usage(Text.OverviewInFoldersToolTip);
            }
        }

        foreach (var pattern in patterns)
        {
            if (await model.AddExclusionPatternAsync(pattern) is { } error) throw CommandFailure.Usage(error);
        }
    }

    public void RemoveExclusions(IEnumerable<string> inputs)
    {
        var patterns = Patterns(inputs);
        if (!patterns.All(Config.Excludes.Contains)) throw Missing(Text.CliExcludeNotFound);
        model.RemoveExclusions(patterns);
    }

    public void Support(int runs, bool share, bool paths)
    {
        if (runs is < 0 or > AppModel.MaxSupportRuns) throw CommandFailure.Usage(Text.CliSupportCount);
        model.SetSupportMode(runs, share, paths);
    }

    public string[] SupportLogs()
    {
        try
        {
            return Directory.EnumerateFiles(files.SupportLogDirectory, "*.ndjson")
                .OrderDescending(StringComparer.Ordinal).ToArray();
        }
        catch (DirectoryNotFoundException)
        {
            return [];
        }
    }

    public RunEntry[] History(int limit) => (Config.Runs ?? []).OrderByDescending(run => run.StartedAt).Take(limit).Select(Result).ToArray();

    public async Task<string> RevealKeyAsync()
    {
        if (Config.RepositoryId is null) throw NotSetUp(Text.ErrorNoRepositoryYet);
        return await model.RevealRecoveryKeyAsync() ?? throw NotSetUp(model.LastError ?? Text.ErrorMissingKey);
    }

    public async Task VerifyKeyAsync(string input)
    {
        if (Config.RepositoryId is null) throw NotSetUp(Text.ErrorNoRepositoryYet);
        var (key, error) = await model.ReadRecoveryKeyAsync();
        if (error is not null) throw CommandFailure.Storage(error);
        if (key is null) throw NotSetUp(Text.ErrorMissingKey);
        if (!RepositoryKeys.Matches(input, key)) throw CommandFailure.Failed(Text.KeyMismatch);
    }
}
