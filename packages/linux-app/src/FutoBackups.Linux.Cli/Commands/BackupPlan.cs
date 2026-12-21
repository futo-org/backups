using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class BackupPlan(CommandLine command, Profile profile, TimeProvider clock, SetupTerminal ui)
{
    public void Validate()
    {
        if (command.Value(Verbs.Name) is { } name && !BackupOptions.ValidName(name)) throw CommandFailure.Usage(Text.CliInvalidName);
        if (command.Value(Verbs.ScheduleOption) is { } schedule) ParseSchedule(schedule);
        if (command.Value(Verbs.Retention) is { } retention) ParseRetention(retention);
        var folders = command.Has(Verbs.Folder) ? Folders(command.Values(Verbs.Folder)) : [BackupOptions.DefaultFolder];
        foreach (var pattern in command.Values(Verbs.Exclude))
        {
            if (Exclusions.CoversAnyFolder(BackupOptions.NormalizeExclusion(pattern), folders, PathStyle.Unix)) throw CommandFailure.Usage(Text.CliInvalidExclude);
        }
    }

    public async Task<(string Name, AppConfig Config)> ChooseAsync(AppConfig config, string? adding = null)
    {
        var name = await ui.PromptAsync(adding ?? command.Value(Verbs.Name), Text.CliBackupName, BackupOptions.DefaultName,
            value => BackupOptions.ValidName(value) ? value : throw CommandFailure.Usage(Text.CliInvalidName));
        var (folders, excludes) = adding is null && !command.Has(Verbs.Folder)
            ? await ui.PromptAsync(null, Text.CliBackupFolder, BackupOptions.DefaultFolder, value => Sources([value]))
            : Sources(command.Values(Verbs.Folder));
        var adopting = adding is not null && command.Has(Verbs.Existing);
        var defaultSchedule = adopting ? Verbs.Manual : BackupOptions.Daily(config.Schedule);
        var defaultRetention = adopting ? BackupOptions.FormatRetention(SnapshotRetention.KeepAll) : BackupOptions.DefaultRetention;
        var schedule = await ui.PromptAsync(command.Value(Verbs.ScheduleOption), Text.CliBackupSchedule, defaultSchedule, ParseSchedule);
        var retention = await ui.PromptAsync(command.Value(Verbs.Retention), Text.CliBackupRetention, defaultRetention, ParseRetention);
        return (name, config with { Folders = folders, Excludes = excludes, Schedule = schedule, Retention = retention.Retention() });
    }

    private (List<string> Folders, List<string> Excludes) Sources(IReadOnlyList<string> values)
    {
        var folders = Folders(values);
        return (folders, Excludes(folders));
    }

    public List<string> Excludes(IReadOnlyList<string> folders)
    {
        var excludes = command.Has(Verbs.NoDefaults) ? [] : Exclusions.RestorableDefaults(folders, ServerDefaults.Home, profile.Desktop).ToList();
        foreach (var pattern in command.Values(Verbs.Exclude).Select(BackupOptions.NormalizeExclusion))
        {
            if (Exclusions.CoversAnyFolder(pattern, folders, PathStyle.Unix)) throw CommandFailure.Usage(Text.CliInvalidExclude);
            if (!excludes.Contains(pattern, StringComparer.Ordinal)) excludes.Add(pattern);
        }

        if (folders.Count > 0) ui.Excludes(excludes.Count);
        return excludes;
    }

    public AppConfig ExcludeKeyFile(AppConfig config)
    {
        var keyFile = command.Value(Verbs.SaveKey) ?? command.Value(Verbs.ImportKey);
        if (keyFile is null || keyFile == Verbs.StandardInput) return config;
        var path = Path.GetFullPath(keyFile);
        var paths = NativePath.InFolders(path, config.Folders).ToList();
        if (command.Has(Verbs.ImportKey) && File.ResolveLinkTarget(path, returnFinalTarget: true) is { } target)
        {
            paths.AddRange(NativePath.InFolders(target.FullName, config.Folders));
        }

        return config with { Excludes = Exclusions.EndingWith(paths, config.Excludes, PathStyle.Unix) };
    }

    public string[] Ignored(string name, AppConfig config)
    {
        var ignored = new List<string>();
        foreach (var flag in command.Flags.Keys)
        {
            var different = flag switch
            {
                Verbs.Name => command.Value(flag) != name,
                Verbs.DeviceName => command.Value(flag) != config.Host,
                Verbs.ServerOption => command.Value(flag) != config.ServerUrl.AbsoluteUri,
                Verbs.Folder => !command.Values(flag).SequenceEqual(config.Folders),
                Verbs.Exclude => command.Values(flag).Select(BackupOptions.NormalizeExclusion).Any(pattern => !config.Excludes.Contains(pattern)),
                Verbs.NoDefaults => config.Excludes.Any(pattern => Exclusions.IsDefault(pattern, ServerDefaults.Home, profile.Desktop)),
                Verbs.ScheduleOption => BackupOptions.ParseSchedule(command.Value(flag)!, clock) != config.Schedule,
                Verbs.Retention => BackupOptions.ParseRetention(command.Value(flag)!) != RetentionPresets.Matching(config.SnapshotRetention),
                Verbs.ImportKey or Verbs.SaveKey => true,
                _ => false,
            };
            if (different) ignored.Add(flag);
        }

        return [.. ignored];
    }

    private List<string> Folders(IReadOnlyList<string> values)
    {
        var result = new List<string>();
        foreach (var path in values)
        {
            if (!Path.IsPathFullyQualified(path) || path.Any(char.IsControl) ||
                NativePath.Folders([Path.GetFullPath(path)], profile.RuntimeDirectory) is not [var folder])
            {
                throw CommandFailure.Usage(Text.CliInvalidFolder);
            }

            if (!result.Contains(folder, StringComparer.Ordinal)) result.Add(folder);
        }

        return result;
    }

    private Schedule ParseSchedule(string value) =>
        BackupOptions.ParseSchedule(value, clock) ?? throw CommandFailure.Usage(Text.CliInvalidSchedule);

    private static RetentionPreset ParseRetention(string value) =>
        BackupOptions.ParseRetention(value) ?? throw CommandFailure.Usage(Text.CliInvalidRetention);
}
