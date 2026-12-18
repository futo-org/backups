using System.Globalization;
using System.Text.Json.Serialization;

using FutoBackups.Core.Restic;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.State;

[JsonConverter(typeof(JsonStringEnumConverter<BackupStatus>))]
public enum BackupStatus
{
    Incomplete,
    Complete,
    Warn,
    Failed,
    Cancelled,
    Skipped,
}

public sealed record CloudOnlySkip(
    [property: JsonPropertyName("count")] int Count,
    [property: JsonPropertyName("bytes")] long Bytes,
    [property: JsonPropertyName("sample")] IReadOnlyList<string> Sample)
{
    public const int SampleLimit = 200;

    public string Headline
    {
        get
        {
            var isFolder = Sample.Any(path => path.EndsWith('\\'));
            var sized = Bytes > 0;
            var sentence = (Count == 1, isFolder, sized) switch
            {
                (true, true, true) => Text.StatusCloudOnlyOneItemSized,
                (true, true, false) => Text.StatusCloudOnlyOneItem,
                (true, false, true) => Text.StatusCloudOnlyOneFileSized,
                (true, false, false) => Text.StatusCloudOnlyOneFile,
                (false, true, true) => Text.StatusCloudOnlyItemsSized,
                (false, true, false) => Text.StatusCloudOnlyItems,
                (false, false, true) => Text.StatusCloudOnlyFilesSized,
                (false, false, false) => Text.StatusCloudOnlyFiles,
            };
            return string.Format(CultureInfo.CurrentCulture, sentence, Count, Format.Bytes(Bytes));
        }
    }

    public string ListTitle => Count > Sample.Count ? string.Format(CultureInfo.CurrentCulture, Text.StatusFirstAndMore, Sample.Count, Count - Sample.Count) : string.Format(CultureInfo.CurrentCulture, Text.StatusAllCount, Count);

    public string TelemetrySizeBucket => Bytes switch
    {
        0 => "0",
        < 100_000_000 => "<100MB",
        < 1_000_000_000 => "<1GB",
        < 10_000_000_000 => "<10GB",
        < 100_000_000_000 => "<100GB",
        _ => ">=100GB",
    };
}

public sealed record RunRecord
{
    [JsonPropertyName("startedAt")] public DateTimeOffset StartedAt { get; init; }
    [JsonPropertyName("finishedAt")] public DateTimeOffset FinishedAt { get; init; }
    [JsonPropertyName("status")] public BackupStatus Status { get; init; }
    [JsonPropertyName("snapshotId")] public string? SnapshotId { get; init; }
    [JsonPropertyName("filesNew")] public int? FilesNew { get; init; }
    [JsonPropertyName("dataAdded")] public long? DataAdded { get; init; }
    [JsonPropertyName("filesProcessed")] public int? FilesProcessed { get; init; }
    [JsonPropertyName("bytesProcessed")] public long? BytesProcessed { get; init; }
    [JsonPropertyName("message")] public string? Message { get; init; }
    [JsonPropertyName("cloudOnlySkipped")] public CloudOnlySkip? CloudOnlySkipped { get; init; }
    [JsonPropertyName("warnings")] public BackupWarnings? Warnings { get; init; }
    [JsonIgnore] public CleanUpOutcome? CleanUp { get; init; }
    [JsonIgnore] public bool FailedBeforeReading { get; init; }

    public BackupWarnings? WarningsForSnapshot(string snapshotId) => SnapshotId == snapshotId ? Warnings : null;
}

public sealed record RememberedRepository(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("lastRun")] RunRecord? LastRun = null,
    [property: JsonPropertyName("scheduleAnchor")] DateTimeOffset? ScheduleAnchor = null,
    [property: JsonPropertyName("failureNotifiedAt")] DateTimeOffset? FailureNotifiedAt = null,
    [property: JsonPropertyName("schedule")] Schedule? Schedule = null,
    [property: JsonPropertyName("accountId")] string? AccountId = null,
    [property: JsonPropertyName("stopped")] bool? Stopped = null)
{
    [JsonPropertyName("writeOnce")] public bool? WriteOnce { get; init; }

    [JsonPropertyName("earlierKey")] public string? EarlierKey { get; init; }
}

public sealed record RememberedBackup(string Key, string DisplayName);

public sealed record AppConfig
{
    public static readonly Uri ProductionServerUrl = new("https://meta.futo.cloud/.well-known/yucca.json");

    public static readonly Uri DevServerUrl = new("http://localhost:3020/api/meta");

    public static readonly int[] ParallelismChoices = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 128];

    [JsonPropertyName("serverURL")] public Uri ServerUrl { get; init; } = ProductionServerUrl;
    [JsonPropertyName("folders")] public IReadOnlyList<string> Folders { get; init; } = [];
    [JsonPropertyName("excludes")] public IReadOnlyList<string> Excludes { get; init; } = [];
    [JsonPropertyName("schedule")] public Schedule Schedule { get; init; } = Schedule.Daily(12, 0);
    [JsonPropertyName("schedulePaused")] public bool SchedulePaused { get; init; }
    [JsonPropertyName("throttle")] public Throttle Throttle { get; init; } = Throttle.Unthrottled;
    [JsonPropertyName("host")] public string Host { get; init; } = string.Empty;
    [JsonPropertyName("repositoryId")] public string? RepositoryId { get; init; }
    [JsonPropertyName("accountId")] public string? AccountId { get; init; }
    [JsonPropertyName("lastRun")] public RunRecord? LastRun { get; init; }
    [JsonPropertyName("scheduleAnchor")] public DateTimeOffset? ScheduleAnchor { get; init; }
    [JsonPropertyName("recoveryKeyConfirmedAt")] public DateTimeOffset? RecoveryKeyConfirmedAt { get; init; }
    [JsonPropertyName("telemetryConsentedAt")] public DateTimeOffset? TelemetryConsentedAt { get; init; }
    [JsonPropertyName("alphaAcknowledgedAt")] public DateTimeOffset? AlphaAcknowledgedAt { get; init; }
    [JsonPropertyName("onboardingCompletedAt")] public DateTimeOffset? OnboardingCompletedAt { get; init; }
    [JsonPropertyName("excludeDefaultsVersion")] public int? ExcludeDefaultsVersion { get; init; }
    [JsonPropertyName("repositoriesByServer")] public IReadOnlyDictionary<string, RememberedRepository>? RepositoriesByServer { get; init; }
    [JsonPropertyName("uploadConnections")] public int? UploadConnections { get; init; }
    [JsonPropertyName("readConcurrency")] public int? ReadConcurrency { get; init; }
    [JsonPropertyName("retention")] public SnapshotRetention? Retention { get; init; }
    [JsonPropertyName("failureNotifiedAt")] public DateTimeOffset? FailureNotifiedAt { get; init; }
    [JsonPropertyName("failureNotificationsEnabled")] public bool? FailureNotificationsEnabled { get; init; }
    [JsonPropertyName("failureNotificationHintDismissedAt")] public DateTimeOffset? FailureNotificationHintDismissedAt { get; init; }
    [JsonPropertyName("fileSecretsNoticeDismissedAt")] public DateTimeOffset? FileSecretsNoticeDismissedAt { get; init; }
    [JsonPropertyName("automaticUpdateChecks")] public bool? AutomaticUpdateChecks { get; init; }
    [JsonPropertyName("supportModeRunsRemaining")] public int? SupportModeRunsRemaining { get; init; }
    [JsonPropertyName("supportModeShareWithFuto")] public bool? SupportModeShareWithFuto { get; init; }
    [JsonPropertyName("supportModeIncludesPaths")] public bool? SupportModeIncludesPaths { get; init; }
    [JsonPropertyName("activeRunStartedAt")] public DateTimeOffset? ActiveRunStartedAt { get; init; }
    [JsonPropertyName("runs")] public IReadOnlyList<RunEntry>? Runs { get; init; }
    [JsonPropertyName("conditions")] public BackupConditions? Conditions { get; init; }
    [JsonPropertyName("keepAwake")] public bool? KeepAwake { get; init; }
    [JsonPropertyName("writeOnce")] public bool? WriteOnce { get; init; }
    [JsonPropertyName("usesDiskSnapshots")] public bool UsesDiskSnapshots { get; init; } = true;
    [JsonPropertyName("waitingForConditionsSince")] public DateTimeOffset? WaitingForConditionsSince { get; init; }
    [JsonPropertyName("dismissedAnnouncements")] public IReadOnlyList<string>? DismissedAnnouncements { get; init; }
    [JsonPropertyName("s3")] public S3Storage? S3 { get; init; }
    [JsonPropertyName("s3Repository")] public DestinationState? S3Repository { get; init; }
    [JsonPropertyName("offersOtherDestination")] public bool? OffersOtherDestination { get; init; }
    [JsonPropertyName("destinationOrder")] public DestinationOrder? DestinationOrder { get; init; }
    [JsonPropertyName("earlierKey")] public string? EarlierKey { get; init; }

    [JsonIgnore] public BackupDestination Target { get; init; }

    [JsonIgnore] public bool SignedOutOfFuto { get; init; }

    [JsonIgnore] public bool UsesS3 => Target == BackupDestination.S3;

    [JsonIgnore] public S3Storage? ActiveS3 => UsesS3 ? S3 : null;

    [JsonIgnore] public bool HasAnyRepository => RepositoryId is not null || S3Repository?.RepositoryId is not null;

    [JsonIgnore] public SnapshotRetention SnapshotRetention => Retention ?? SnapshotRetention.Standard;

    [JsonIgnore] public BackupConditions BackupConditions => Conditions ?? BackupConditions.None;

    [JsonIgnore] public bool KeepsAwake => KeepAwake ?? true;

    [JsonIgnore] public DestinationOrder BackupOrder => DestinationOrder ?? State.DestinationOrder.FutoFirst;

    [JsonIgnore] public bool IsWriteOnce => !UsesS3 && (WriteOnce ?? false);

    [JsonIgnore] public IReadOnlyList<string> DismissedAnnouncementIds => DismissedAnnouncements ?? [];

    [JsonIgnore] public DateTimeOffset? LastStartedAt => new[] { LastRun?.StartedAt, S3Repository?.LastRun?.StartedAt }.Max();

    [JsonIgnore] public DateTimeOffset? ScheduleReference => LastStartedAt is { } started && ScheduleAnchor is { } anchor ? (started > anchor ? started : anchor) : LastStartedAt ?? ScheduleAnchor;

    [JsonIgnore] public bool SendsFailureNotifications => FailureNotificationsEnabled ?? true;

    [JsonIgnore] public bool IsProductionServer => ServerUrl == ProductionServerUrl;

    [JsonIgnore] public string ServerDisplayName => ServerDisplayNameOf(ServerUrl);

    public static string ServerDisplayNameOf(Uri server) => server == ProductionServerUrl
        ? "futo.cloud"
        : server.IsDefaultPort ? server.Host : $"{server.Host}:{server.Port}";

    [JsonIgnore] public string DestinationDisplayName => ActiveS3?.HostDisplayName ?? ServerDisplayName;

    public static AppConfig Defaults(string host, string home, DesktopPlatform platform) => new()
    {
        Excludes = Exclusions.Defaults(home, platform),
        Host = host,
        ExcludeDefaultsVersion = platform.CurrentDefaultExcludesVersion,
        FailureNotificationsEnabled = true,
        Schedule = Schedule.SpreadDefault(Random.Shared),
    };

    public bool IsOn(BackupDestination destination, bool signedIntoFuto) => EarlierKeyFor(destination) is null && (destination == BackupDestination.S3
        ? S3 is not null && S3Repository?.RepositoryId is not null
        : signedIntoFuto && RepositoryId is not null);

    public string? EarlierKeyFor(BackupDestination destination) => destination == BackupDestination.S3 ? S3Repository?.EarlierKey : EarlierKey;

    public AppConfig ClearingEarlierKey(BackupDestination destination) => destination == BackupDestination.S3
        ? this with { S3Repository = S3Repository is null ? null : S3Repository with { EarlierKey = null } }
        : this with { EarlierKey = null };

    public IReadOnlyList<BackupDestination> Destinations(bool signedIntoFuto) =>
        [.. Enum.GetValues<BackupDestination>().Where(destination => IsOn(destination, signedIntoFuto))];

    public IReadOnlyList<BackupDestination> RunDestinations(bool holdsFutoToken) =>
        Target == BackupDestination.Futo ? Destinations(holdsFutoToken && !SignedOutOfFuto) : [Target];

    public string? RepositoryFor(BackupDestination destination) => destination == BackupDestination.S3 ? S3Repository?.RepositoryId : RepositoryId;

    public string? KeptRepositoryFor(BackupDestination destination)
    {
        if (destination == BackupDestination.S3) return S3 is null || S3Repository?.EarlierKey is not null ? null : S3Repository?.RepositoryId;
        if (RepositoryId is not null) return EarlierKey is null ? RepositoryId : null;
        return StoppedFutoBackup is { EarlierKey: null } stopped ? stopped.Id : null;
    }

    private RememberedRepository? StoppedFutoBackup => RepositoriesByServer?.GetValueOrDefault(ServerUrl.AbsoluteUri);

    private bool IsRotatedWithCurrent(string key) => key == ServerUrl.AbsoluteUri && RepositoryId is null;

    [JsonIgnore]
    public IReadOnlyList<RememberedBackup> RememberedOnCurrentKey =>
        [.. (RepositoriesByServer ?? new Dictionary<string, RememberedRepository>())
            .Where(entry => entry.Value.EarlierKey is null && !IsRotatedWithCurrent(entry.Key))
            .OrderBy(entry => entry.Key, StringComparer.Ordinal)
            .Select(entry => new RememberedBackup(entry.Key, RememberedDisplayName(entry.Key)))];

    public static string RememberedDisplayName(string key) => key.StartsWith(S3Storage.DestinationKeyPrefix, StringComparison.Ordinal)
        ? S3Storage.DisplayNameOf(key[S3Storage.DestinationKeyPrefix.Length..])
        : Uri.TryCreate(key, UriKind.Absolute, out var server) ? ServerDisplayNameOf(server) : key;

    public AppConfig MarkingEarlierKey(IReadOnlyList<RememberedBackup> backups, string fingerprint) => ReplacingEarlierKey(backups, null, fingerprint);

    public AppConfig UnmarkingEarlierKey(IReadOnlyList<RememberedBackup> backups, string fingerprint) => ReplacingEarlierKey(backups, fingerprint, null);

    private AppConfig ReplacingEarlierKey(IReadOnlyList<RememberedBackup> backups, string? from, string? to)
    {
        var remembered = new Dictionary<string, RememberedRepository>(RepositoriesByServer ?? new Dictionary<string, RememberedRepository>());
        foreach (var backup in backups)
        {
            if (remembered.TryGetValue(backup.Key, out var repository) && repository.EarlierKey == from)
            {
                remembered[backup.Key] = repository with { EarlierKey = to };
            }
        }

        return this with { RepositoriesByServer = remembered.Count == 0 ? null : remembered };
    }

    [JsonIgnore]
    public IReadOnlyList<BackupDestination> DestinationsWithRepositories =>
        [.. Enum.GetValues<BackupDestination>().Where(destination => KeptRepositoryFor(destination) is not null)];

    public RunRecord? LastRunFor(BackupDestination destination) => destination == BackupDestination.S3 ? S3Repository?.LastRun : LastRun;

    public DateTimeOffset? FailureNotifiedAtFor(BackupDestination destination) => destination == BackupDestination.S3 ? S3Repository?.FailureNotifiedAt : FailureNotifiedAt;

    public RunRecord? CombinedLastRun(IReadOnlyList<BackupDestination> destinations) => LastRuns(destinations)?.Combined;

    public BackupRun? LastRuns(IReadOnlyList<BackupDestination> destinations)
    {
        var runs = (destinations.Count == 0 ? [BackupDestination.Futo] : destinations)
            .Select(destination => LastRunFor(destination) is { } record ? new DestinationRun(destination, record) : null)
            .OfType<DestinationRun>()
            .ToList();
        return runs.Count == 0 ? null : new BackupRun(runs);
    }

    public AppConfig For(BackupDestination destination)
    {
        if (destination == Target) return this;
        if (Target != BackupDestination.Futo) throw new InvalidOperationException("A destination's view cannot be viewed as another destination.");
        return this with
        {
            Target = destination,
            RepositoryId = S3Repository?.RepositoryId,
            LastRun = S3Repository?.LastRun,
            FailureNotifiedAt = S3Repository?.FailureNotifiedAt,
            WriteOnce = null,
            EarlierKey = S3Repository?.EarlierKey,
            RepositoriesByServer = null,
        };
    }

    public AppConfig WithRepository(BackupDestination destination, string? repositoryId) => destination == BackupDestination.S3
        ? this with { S3Repository = (S3Repository ?? new DestinationState()) with { RepositoryId = repositoryId } }
        : this with { RepositoryId = repositoryId };

    public AppConfig WithLastRun(BackupDestination destination, RunRecord? record) => destination == BackupDestination.S3
        ? this with { S3Repository = (S3Repository ?? new DestinationState()) with { LastRun = record } }
        : this with { LastRun = record };

    public AppConfig WithFailureNotifiedAt(BackupDestination destination, DateTimeOffset? at) => destination == BackupDestination.S3
        ? this with { S3Repository = (S3Repository ?? new DestinationState()) with { FailureNotifiedAt = at } }
        : this with { FailureNotifiedAt = at };

    public AppConfig SwitchingServer(Uri url)
    {
        if (url == ServerUrl) return this;
        var remembered = RepositoryId is { } id
            ? Remembering(ServerUrl.AbsoluteUri, new RememberedRepository(id, LastRun, ScheduleAnchor, FailureNotifiedAt, Schedule, AccountId) { WriteOnce = WriteOnce, EarlierKey = EarlierKey })
            : Remembering(null, null);
        var restored = remembered.GetValueOrDefault(url.AbsoluteUri) is { Stopped: not true } kept ? kept : null;
        return this with
        {
            ServerUrl = url,
            RepositoryId = restored?.Id,
            AccountId = restored?.AccountId,
            LastRun = restored?.LastRun,
            ScheduleAnchor = restored?.ScheduleAnchor,
            FailureNotifiedAt = restored?.FailureNotifiedAt,
            Schedule = restored?.Schedule ?? Schedule,
            RepositoriesByServer = remembered.Count == 0 ? null : remembered,
            WriteOnce = restored?.WriteOnce,
            EarlierKey = restored?.EarlierKey,
        };
    }

    public AppConfig StoppingFuto()
    {
        var remembered = Remembering(ServerUrl.AbsoluteUri, RepositoryId is { } id ? new RememberedRepository(id, LastRun, null, FailureNotifiedAt, AccountId: AccountId, Stopped: true) { WriteOnce = WriteOnce, EarlierKey = EarlierKey } : null);
        return this with { RepositoryId = null, LastRun = null, FailureNotifiedAt = null, WriteOnce = null, EarlierKey = null, RepositoriesByServer = remembered.Count == 0 ? null : remembered };
    }

    public AppConfig ResumingFuto()
    {
        if (RepositoryId is not null || RepositoriesByServer?.GetValueOrDefault(ServerUrl.AbsoluteUri) is not { } restored) return this;
        var remembered = Remembering(ServerUrl.AbsoluteUri, null);
        return this with
        {
            RepositoryId = restored.Id,
            AccountId = restored.AccountId ?? AccountId,
            LastRun = restored.LastRun,
            FailureNotifiedAt = restored.FailureNotifiedAt,
            WriteOnce = restored.WriteOnce,
            EarlierKey = restored.EarlierKey,
            RepositoriesByServer = remembered.Count == 0 ? null : remembered,
        };
    }

    public AppConfig UsingS3Storage(S3Storage storage)
    {
        if (S3 is { } current && current.DestinationKey == storage.DestinationKey) return this with { S3 = storage };
        var remembered = RememberingS3();
        var restored = remembered.GetValueOrDefault(storage.DestinationKey);
        remembered.Remove(storage.DestinationKey);
        return this with
        {
            S3 = storage,
            S3Repository = restored is null ? null : new DestinationState(restored.Id, restored.LastRun, restored.FailureNotifiedAt, restored.EarlierKey),
            RepositoriesByServer = remembered.Count == 0 ? null : remembered,
        };
    }

    public AppConfig RemovingS3Storage()
    {
        var remembered = RememberingS3();
        return this with { S3 = null, S3Repository = null, RepositoriesByServer = remembered.Count == 0 ? null : remembered };
    }

    public AppConfig Forgetting(BackupDestination destination)
    {
        if (destination == BackupDestination.S3) return this with { S3 = null, S3Repository = null };
        var remembered = Remembering(ServerUrl.AbsoluteUri, null);
        return this with { RepositoryId = null, AccountId = null, LastRun = null, FailureNotifiedAt = null, WriteOnce = null, EarlierKey = null, RepositoriesByServer = remembered.Count == 0 ? null : remembered };
    }

    public bool RetainsBackupOnCurrentKeyBesides(BackupDestination destination)
    {
        var rest = Forgetting(destination);
        return (rest.RepositoryId is not null && rest.EarlierKey is null)
            || rest.S3Repository is { RepositoryId: not null, EarlierKey: null }
            || rest.RepositoriesByServer?.Values.Any(repository => repository.EarlierKey is null) == true;
    }

    public bool Remembers(string repositoryId) => RepositoriesByServer?.Values.Any(repository => repository.Id == repositoryId) == true;

    public bool RetainsBackupBesides(BackupDestination destination) => Forgetting(destination) is var rest && (rest.HasAnyRepository || rest.RepositoriesByServer is { Count: > 0 });

    private Dictionary<string, RememberedRepository> RememberingS3() =>
        S3 is { } current ? Remembering(current.DestinationKey, S3Repository?.RepositoryId is { } id ? new RememberedRepository(id, S3Repository.LastRun, null, S3Repository.FailureNotifiedAt) { EarlierKey = S3Repository.EarlierKey } : null) : Remembering(null, null);

    private Dictionary<string, RememberedRepository> Remembering(string? key, RememberedRepository? repository)
    {
        var remembered = new Dictionary<string, RememberedRepository>(RepositoriesByServer ?? new Dictionary<string, RememberedRepository>());
        if (key is null) return remembered;
        if (repository is null)
        {
            remembered.Remove(key);
        }
        else
        {
            remembered[key] = repository;
        }

        return remembered;
    }

    public AppConfig AddingNewDefaultExcludes(string home, DesktopPlatform platform, out bool changed)
    {
        var seen = ExcludeDefaultsVersion ?? 1;
        changed = seen < platform.CurrentDefaultExcludesVersion;
        if (!changed) return this;
        var style = platform.PathStyle;
        var excludes = Excludes.ToList();
        foreach (var pattern in platform.DefaultExcludesByVersion.Skip(seen).SelectMany(version => version))
        {
            var expanded = Exclusions.ExpandHome(pattern, home, style);
            var coversChosenFolder = ExcludePattern.Parse(expanded, style) is { } parsed && Folders.Any(parsed.Matches);
            if (!excludes.Contains(expanded, style.Comparer) && !coversChosenFolder)
            {
                excludes.Add(expanded);
            }
        }

        return this with { Excludes = excludes, ExcludeDefaultsVersion = platform.CurrentDefaultExcludesVersion };
    }
}
