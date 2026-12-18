using System.Globalization;

using FutoBackups.Core.Engine;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Core.Models;

public sealed partial class AppModel
{
    public bool LaunchAtLogin
    {
        get => platform.LaunchAtLogin;
        set
        {
            try
            {
                platform.LaunchAtLogin = value;
            }
            catch (Exception error)
            {
                LastError = string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotChangeLaunchAtLogin, error.Message);
            }

            OnPropertyChanged();
        }
    }

    public IReadOnlyList<string> NormalizedFolders(IEnumerable<string> paths, Action<string>? onExcluded = null) =>
        ReportExcludedFolder(CheckFolderExclusions(NormalizeEligibleFolders(paths), Config.Excludes), onExcluded);

    public async Task<IReadOnlyList<string>> NormalizedFoldersAsync(IEnumerable<string> paths, Action<string>? onExcluded = null)
    {
        var folders = await Task.Run(() => NormalizeEligibleFolders(paths));
        IReadOnlyList<string> excludes;
        (IReadOnlyList<string> Folders, string? Excluded) checkedFolders;
        do
        {
            excludes = Config.Excludes;
            checkedFolders = await Task.Run(() => CheckFolderExclusions(folders, excludes));
        }
        while (!ReferenceEquals(excludes, Config.Excludes));

        return ReportExcludedFolder(checkedFolders, onExcluded);
    }

    private IReadOnlyList<string> NormalizeEligibleFolders(IEnumerable<string> paths)
    {
        var folders = platform.NormalizedFolders(paths);
        if (folders.Count == 0) return folders;

        var mandatory = Exclusions.EndingWith(platform.MandatoryExcludedPaths(folders), [], Style);
        return folders.Where(folder => !Exclusions.IsExcluded(folder, mandatory, Style)).ToList();
    }

    private (IReadOnlyList<string> Folders, string? Excluded) CheckFolderExclusions(IReadOnlyList<string> folders, IReadOnlyList<string> excludes)
    {
        var accepted = new List<string>();
        string? excluded = null;
        foreach (var folder in folders)
        {
            if (Exclusions.ExcludesFolderContents(folder, excludes, Style))
            {
                excluded ??= folder;
                continue;
            }

            accepted.Add(folder);
        }

        return (accepted, excluded);
    }

    private IReadOnlyList<string> ReportExcludedFolder((IReadOnlyList<string> Folders, string? Excluded) result, Action<string>? onExcluded)
    {
        if (result.Excluded is { } excluded)
        {
            var message = string.Format(CultureInfo.CurrentCulture, Text.ErrorFolderExcluded, excluded);
            if (onExcluded is null) LastError = message;
            else onExcluded(message);
        }

        return result.Folders;
    }

    public void AddFolders(IEnumerable<string> paths) => AddNormalizedFolders(NormalizedFolders(paths));

    public void AddNormalizedFolders(IReadOnlyList<string> added)
    {
        if (added.Count == 0) return;
        UpdateConfig(config =>
        {
            var folders = config.Folders.ToList();
            folders.AddRange(added.Where(path => !folders.Contains(path, Style.Comparer)));
            return config with { Folders = folders, ScheduleAnchor = config.ScheduleAnchor ?? DateTimeOffset.Now };
        });
        ReportRepositoryChange();
    }

    public void RemoveFolder(string path)
    {
        var remaining = Config.Folders.Where(folder => folder != path).ToList();
        if (remaining.Count == Config.Folders.Count) return;
        if (remaining.Count == 0)
        {
            LastError = Text.FoldersKeepOne;
            return;
        }

        UpdateConfig(config => config with { Folders = remaining });
        ReportRepositoryChange();
    }

    public bool HasAllDefaultExclusions => Exclusions.RestorableDefaults(Config.Folders, platform.Home, platform.Desktop).All(pattern => Config.Excludes.Contains(pattern, Style.Comparer));

    public bool IsDefaultExclusion(string pattern) => Exclusions.IsDefault(pattern, platform.Home, platform.Desktop);

    public void AddExcludedPaths(IReadOnlyList<string> paths)
    {
        if (!paths.All(CanExcludePath))
        {
            LastError = Text.OverviewInFoldersToolTip;
            return;
        }

        UpdateExclusions(Exclusions.Excluding(paths, Config.Excludes, Style));
    }

    public bool IsExcludedPath(string path) => Exclusions.IsExcluded(path, Config.Excludes, Style);

    public bool CanExcludePath(string path) => !Exclusions.WouldExcludeAnyFolder(path, Config.Folders, Style);

    public string? AddExclusionPattern(string input)
    {
        if (Exclusions.NormalizedPattern(input, platform.Home, Style) is not { } pattern) return Text.ErrorEnterFolderFilePattern;
        return AddCheckedExclusionPattern(pattern, Exclusions.CoversAnyFolder(pattern, Config.Folders, Style));
    }

    public async Task<string?> AddExclusionPatternAsync(string input)
    {
        if (Exclusions.NormalizedPattern(input, platform.Home, Style) is not { } pattern) return Text.ErrorEnterFolderFilePattern;
        var style = Style;
        IReadOnlyList<string> folders;
        bool coversFolder;
        do
        {
            folders = Config.Folders;
            coversFolder = await Task.Run(() => Exclusions.CoversAnyFolder(pattern, folders, style));
        }
        while (!ReferenceEquals(folders, Config.Folders));

        return AddCheckedExclusionPattern(pattern, coversFolder);
    }

    private string? AddCheckedExclusionPattern(string pattern, bool coversFolder)
    {
        if (coversFolder) return Text.OverviewInFoldersToolTip;
        try
        {
            UpdateExclusions(Exclusions.Adding([pattern], Config.Excludes, Style));
            return null;
        }
        catch (ExclusionException)
        {
            return Text.ErrorAlreadyExcluded;
        }
    }

    public IReadOnlyList<string> CustomExclusions => Config.Excludes.Where(pattern => !IsDefaultExclusion(pattern)).ToList();

    public IReadOnlyList<string> CustomExclusionsMatching(string query) => Exclusions.Matching(CustomExclusions, query, platform.Home, Style);

    public string ExclusionLabel(string pattern) => Exclusions.Label(pattern, platform.Home, Style);

    public void RemoveExclusion(string pattern) => RemoveExclusions([pattern]);

    public void RemoveExclusions(IReadOnlyCollection<string> patterns) => UpdateExclusions(Config.Excludes.Where(exclude => !patterns.Contains(exclude)).ToList());

    public void RestoreDefaultExclusions() => UpdateExclusions(Exclusions.RestoringDefaults(Config.Excludes, Config.Folders, platform.Home, platform.Desktop));

    private void UpdateExclusions(IReadOnlyList<string> excludes)
    {
        if (excludes.SequenceEqual(Config.Excludes)) return;
        UpdateConfig(config => config with { Excludes = excludes });
        OnPropertyChanged(nameof(HasAllDefaultExclusions));
        Report("Updated exclusions", new() { ["count"] = excludes.Count });
    }

    public void SetSchedule(Schedule schedule)
    {
        if (schedule == Config.Schedule) return;
        UpdateConfig(config => config with { Schedule = schedule, ScheduleAnchor = DateTimeOffset.Now });
        EndRetry(false);
        RecomputeNextRun();
        ReportSchedule();
        Report("Updated schedule", new() { ["schedule"] = ScheduleDescription(schedule) });
    }

    public void SetSchedulePaused(bool paused)
    {
        if (paused == Config.SchedulePaused) return;
        UpdateConfig(config => config with { SchedulePaused = paused, ScheduleAnchor = paused ? config.ScheduleAnchor : DateTimeOffset.Now });
        EndRetry(false);
        RecomputeNextRun();
        ReportSchedule();
        Report(paused ? "Paused schedule" : "Resumed schedule");
    }

    public void SetUploadConnections(int? connections)
    {
        if (connections == Config.UploadConnections) return;
        UpdateConfig(config => config with { UploadConnections = connections });
        Report("Updated parallelism", new() { ["uploadConnections"] = connections?.ToString(CultureInfo.InvariantCulture) ?? "auto" });
    }

    public void SetReadConcurrency(int? concurrency)
    {
        if (concurrency == Config.ReadConcurrency) return;
        UpdateConfig(config => config with { ReadConcurrency = concurrency });
        Report("Updated parallelism", new() { ["readConcurrency"] = concurrency?.ToString(CultureInfo.InvariantCulture) ?? "auto" });
    }

    public async Task<string?> SetRetentionAsync(SnapshotRetention retention)
    {
        var changed = false;
        var error = await UpdateConfigOnDiskAsync(config =>
        {
            changed = !(config.IsWriteOnce && !config.IsOn(BackupDestination.S3, HasSession)) && retention != config.SnapshotRetention;
            return changed ? config with { Retention = retention } : config;
        });
        if (error is null && changed)
        {
            Report("Updated snapshot retention", new() { ["retentionPolicy"] = retention.TelemetryValue });
        }

        return error;
    }

    public void SetFailureNotifications(bool enabled)
    {
        if (enabled == Config.SendsFailureNotifications) return;
        UpdateConfig(config => config with { FailureNotificationsEnabled = enabled });
        if (!enabled)
        {
            platform.WithdrawFailureNotifications();
        }
    }

    public void SetBackupConditions(BackupConditions conditions)
    {
        if (conditions == Config.BackupConditions) return;
        UpdateConfig(config => config with { Conditions = conditions });
        Report("Updated backup conditions", new() { ["conditions"] = conditions.Required.Select(condition => condition.TelemetryName).ToArray(), ["runAnywayAfterDays"] = conditions.RunAnywayAfterDays ?? 0 });
        Tick();
    }

    public void SetDestinationOrder(DestinationOrder order)
    {
        if (order == Config.BackupOrder) return;
        UpdateConfig(config => config with { DestinationOrder = order });
    }

    public void SetKeepAwake(bool enabled)
    {
        if (enabled == Config.KeepsAwake) return;
        UpdateConfig(config => config with { KeepAwake = enabled });
        Report("Updated keep awake", new() { ["enabled"] = enabled });
    }

    public void SetDiskSnapshots(bool enabled)
    {
        if (enabled == Config.UsesDiskSnapshots) return;
        UpdateConfig(config => config with { UsesDiskSnapshots = enabled });
        Report("Updated disk snapshots", new() { ["enabled"] = enabled });
    }

    public async Task<string?> RenameRepositoryAsync(string name)
    {
        var trimmed = name.Trim();
        if (trimmed.Length == 0) return Text.SettingsBackupNameRequired;
        return PrimaryDestination == BackupDestination.S3 ? await RenameS3RepositoryAsync(trimmed) : await UpdateThisRepositoryAsync(trimmed, null);
    }

    private async Task<string?> RenameS3RepositoryAsync(string name)
    {
        if (engine is null) return missingHelperText ?? SetupIncomplete;
        if (Config.S3Repository?.RepositoryId is not { } repositoryId) return Text.ErrorNoRepositoryYet;
        var generation = sessionGeneration;
        try
        {
            var renamed = await engine.RenameS3RepositoryAsync(Config.For(BackupDestination.S3), name);
            if (generation != sessionGeneration || Config.S3Repository?.RepositoryId != repositoryId) return null;
            ThisRepository = renamed;
            return null;
        }
        catch (Exception error)
        {
            return Message(error, BackupDestination.S3) ?? error.Message;
        }
    }

    public async Task<string?> EnableWriteOnceAsync()
    {
        var error = await UpdateThisRepositoryAsync(null, true);
        if (error is null)
        {
            UpdateConfig(config => config with { WriteOnce = true });
        }

        return error;
    }

    public async Task<string?> DisableWriteOnceAsync()
    {
        if (Config.RepositoryId is not { } repositoryId || sessionToken is null) return Text.CommonNotSignedIn;
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, sessionToken);
            var url = await client.CreateTicketAsync(TicketActions.DisableWriteOnce, repositoryId);
            if (!await platform.OpenAsync(url)) return Text.SettingsWriteOnceNotOpened;
            WaitingForWriteOnceOff = true;
            _ = WatchWriteOnceOffAsync();
            return null;
        }
        catch (Exception error)
        {
            return Message(error) ?? error.Message;
        }
    }

    private async Task WatchWriteOnceOffAsync()
    {
        for (var attempt = 0; attempt < 120 && WaitingForWriteOnceOff; attempt++)
        {
            await Task.Delay(TimeSpan.FromSeconds(5));
            await RefreshStorageAsync();
        }

        WaitingForWriteOnceOff = false;
    }

    private async Task<string?> UpdateThisRepositoryAsync(string? name, bool? writeOnce)
    {
        if (Config.RepositoryId is not { } repositoryId || sessionToken is null) return Text.CommonNotSignedIn;
        var generation = FutoSession;
        try
        {
            var client = await account.ClientAsync(Config.ServerUrl, sessionToken);
            var updated = await client.UpdateRepositoryAsync(repositoryId, name, writeOnce);
            if (generation != FutoSession || Config.RepositoryId != repositoryId) return Text.CommonNotSignedIn;
            ThisRepository = updated;
            Report("Updated repository", new() { ["repositoryId"] = repositoryId });
            return null;
        }
        catch (Exception error)
        {
            if (generation != FutoSession) return Text.CommonNotSignedIn;
            return Message(error) ?? error.Message;
        }
    }

    public bool AllowsBackgroundUpdateChecks => Config.OnboardingCompletedAt is not null && Config.AutomaticUpdateChecks == true;

    public void SetAutomaticUpdateChecks(bool enabled) => UpdateConfig(config => config with { AutomaticUpdateChecks = enabled });

    public void DismissFileSecretsNotice() => UpdateConfig(config => config with { FileSecretsNoticeDismissedAt = DateTimeOffset.Now });

    public void GrantTelemetryConsent()
    {
        UpdateConfig(config => config with { TelemetryConsentedAt = DateTimeOffset.Now });
        Report("Telemetry consent granted");
    }

    public void AcknowledgeAlpha() => UpdateConfig(config => config with { AlphaAcknowledgedAt = DateTimeOffset.Now });

    public async Task<string?> SetThrottleAsync(Func<Throttle, Throttle> change)
    {
        var changed = false;
        var error = await UpdateConfigOnDiskAsync(config =>
        {
            var throttle = change(config.Throttle);
            changed = throttle != config.Throttle;
            return changed ? config with { Throttle = throttle } : config;
        });
        if (error is null && changed && engine is not null)
        {
            _ = engine.UpdateThrottleAsync(Config.Throttle);
        }

        return error;
    }

    public void SetServerUrl(Uri url)
    {
        if (url == Config.ServerUrl) return;
        Logout();
        platform.WithdrawFailureNotifications();
        UpdateConfig(config => config.SwitchingServer(url));
        ResetAnnouncements();
        RecomputeNextRun();
    }

    public const int MaxSupportRuns = 20;

    public void SetSupportMode(int runs, bool shareWithFuto, bool includePaths)
    {
        UpdateConfig(config => config with { SupportModeRunsRemaining = runs > 0 ? Math.Min(runs, MaxSupportRuns) : null, SupportModeShareWithFuto = runs > 0 ? shareWithFuto : null, SupportModeIncludesPaths = runs > 0 ? includePaths : null });
        _ = CloseRetryLogAsync();
        Report(runs > 0 ? "Turned on support mode" : "Turned off support mode", new() { ["runs"] = runs }, force: runs > 0 && shareWithFuto);
    }

    private static string ScheduleDescription(Schedule schedule) => schedule.Kind switch
    {
        ScheduleKind.Manual => "manual",
        ScheduleKind.Hourly => "hourly",
        ScheduleKind.Daily => $"daily {schedule.Hour:00}:{schedule.Minute:00}",
        ScheduleKind.Custom => $"custom {schedule.Cron}",
        _ => $"weekly {schedule.Weekday.ToString().ToLowerInvariant()} {schedule.Hour:00}:{schedule.Minute:00}",
    };
}
