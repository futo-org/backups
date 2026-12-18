using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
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
            if (Exclusions.CoversAnyFolder(Normalize(pattern), folders, PathStyle.Unix)) throw CommandFailure.Usage(Text.CliInvalidExclude);
        }
    }

    public (string Name, AppConfig Config) Choose(AppConfig config)
    {
        var name = command.Value(Verbs.Name) ?? ui.Prompt(Text.CliBackupName, BackupOptions.DefaultName);
        if (!BackupOptions.ValidName(name)) throw CommandFailure.Usage(Text.CliInvalidName);
        var folders = Folders(command.Has(Verbs.Folder) ? command.Values(Verbs.Folder)
            : [ui.Prompt(Text.CliBackupFolder, BackupOptions.DefaultFolder)]);
        var excludes = command.Has(Verbs.NoDefaults) ? [] : Exclusions.RestorableDefaults(folders, ServerDefaults.Home, profile.Desktop).ToList();
        foreach (var pattern in command.Values(Verbs.Exclude).Select(Normalize))
        {
            if (Exclusions.CoversAnyFolder(pattern, folders, PathStyle.Unix)) throw CommandFailure.Usage(Text.CliInvalidExclude);
            if (!excludes.Contains(pattern, StringComparer.Ordinal)) excludes.Add(pattern);
        }

        ui.Excludes(excludes.Count);
        var schedule = ParseSchedule(command.Value(Verbs.ScheduleOption) ?? ui.Prompt(Text.CliBackupSchedule, BackupOptions.Daily(config.Schedule)));
        var retention = ParseRetention(command.Value(Verbs.Retention) ?? ui.Prompt(Text.CliBackupRetention, BackupOptions.DefaultRetention));
        return (name, config with { Folders = folders, Excludes = excludes, Schedule = schedule, Retention = retention.Retention() });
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
                Verbs.Exclude => command.Values(flag).Select(Normalize).Any(pattern => !config.Excludes.Contains(pattern)),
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

    private static string Normalize(string input)
    {
        var pattern = Exclusions.NormalizedPattern(input, ServerDefaults.Home, PathStyle.Unix);
        if (pattern is null || pattern.Any(char.IsControl) || ExcludePattern.Parse(pattern.TrimStart('!'), PathStyle.Unix) is null)
        {
            throw CommandFailure.Usage(Text.CliInvalidExclude);
        }

        return pattern;
    }

    private Schedule ParseSchedule(string value) =>
        BackupOptions.ParseSchedule(value, clock) ?? throw CommandFailure.Usage(Text.CliInvalidSchedule);

    private static RetentionPreset ParseRetention(string value) =>
        BackupOptions.ParseRetention(value) ?? throw CommandFailure.Usage(Text.CliInvalidRetention);
}
