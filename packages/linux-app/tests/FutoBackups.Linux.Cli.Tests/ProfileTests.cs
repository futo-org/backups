using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;
using FutoBackups.Linux.Platform;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class ProfileTests
{
    [Fact]
    public void EveryPersistedFieldBelongsToTheMachineOrOneBackup()
    {
        string[] machine =
        [
            "serverURL", "host", "accountId", "recoveryKeyConfirmedAt", "telemetryConsentedAt", "throttle",
            "uploadConnections", "readConcurrency",
        ];
        string[] backup =
        [
            "repositoryId", "folders", "excludes", "excludeDefaultsVersion", "schedule", "schedulePaused", "lastRun",
            "scheduleAnchor", "alphaAcknowledgedAt", "onboardingCompletedAt", "repositoriesByServer", "retention",
            "failureNotifiedAt", "failureNotificationsEnabled", "failureNotificationHintDismissedAt", "fileSecretsNoticeDismissedAt",
            "automaticUpdateChecks", "supportModeRunsRemaining", "supportModeShareWithFuto", "supportModeIncludesPaths",
            "activeRunStartedAt", "runs", "conditions", "keepAwake", "writeOnce", "usesDiskSnapshots",
            "diskSnapshotsWorked", "lastDiskSnapshotFallback", "diskSnapshotsNoticeAcknowledgedAt",
            "waitingForConditionsSince", "dismissedAnnouncements",
        ];
        var fields = ConfigStore.JsonOptions.GetTypeInfo<AppConfig>().Properties.Where(p => p.Get is not null).Select(p => p.Name);
        Assert.Equal(machine.Concat(backup).Order(StringComparer.Ordinal), fields.Order(StringComparer.Ordinal));
        var shared = MachineJson.Default.MachineSettings.Properties.Select(p => p.Name).Where(name => name != "version");
        Assert.Equal(machine.Order(StringComparer.Ordinal), shared.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void MachineOverlayPreservesInstanceSettings()
    {
        var source = new AppConfig
        {
            ServerUrl = AppConfig.DevServerUrl,
            AccountId = "account",
            Host = "host",
            TelemetryConsentedAt = DateTimeOffset.UnixEpoch,
            RecoveryKeyConfirmedAt = DateTimeOffset.UnixEpoch.AddHours(1),
            Throttle = new Throttle(2345),
            UploadConnections = 4,
            ReadConcurrency = 2,
        };
        var target = new AppConfig
        {
            Folders = ["/srv"],
            RepositoryId = "other",
            Schedule = Schedule.Hourly,
            SchedulePaused = true,
            DiskSnapshotsWorked = new DiskSnapshotsWorked(DateTimeOffset.UnixEpoch, ["unit"]),
            LastDiskSnapshotFallback = new DiskSnapshotFallback("unavailable", ["/srv"], []),
            DiskSnapshotsNoticeAcknowledgedAt = DateTimeOffset.UnixEpoch.AddHours(2),
        };
        var machine = MachineSettings.From(source);
        var merged = machine.Overlay(target);
        Assert.Equal(machine, MachineSettings.From(merged));
        Assert.Equal(target, MachineSettings.From(target).Overlay(merged));
    }

    [Fact]
    public void ExistingSystemBackupsPickUpUserDeviceExclusions()
    {
        var config = new AppConfig { Folders = ["/"], Excludes = ["/custom"], ExcludeDefaultsVersion = 1 };
        var updated = config.AddingNewDefaultExcludes(ServerDefaults.Home, Profile.System.Desktop, out var changed);
        Assert.True(changed);
        Assert.Contains("/custom", updated.Excludes);
        Assert.True(Exclusions.IsExcluded("/home/ada/.local/share/futo-backups/devices/cache-abc/pack", updated.Excludes, PathStyle.Unix));
        Assert.True(Exclusions.IsExcluded("/home/ada/.config/futo-backups/device-keys/credentials.key", updated.Excludes, PathStyle.Unix));
        Assert.False(Exclusions.IsExcluded("/home/ada/Documents", updated.Excludes, PathStyle.Unix));
    }

    [Fact]
    public void ServerDefaultsKeepVolumesAndUseFiveMinuteSlots()
    {
        Assert.Equal([
            "/proc", "/sys", "/dev", "/run", "/tmp", "/var/tmp", "/var/cache", "/var/lib/futo-backups-helper",
            "/swapfile", "/swap.img", "/root/.cache", "/home/*/.cache", "/root/.local/share/Trash", "/home/*/.local/share/Trash",
            "**/lost+found", "**/.snapshots", "**/.zfs", "/snap", "/var/lib/docker/overlay2", "/var/lib/docker/buildkit",
            "/var/lib/containers/storage/overlay",
        ], Profile.System.Desktop.DefaultExcludesByVersion[0]);
        var random = new Random(123);
        var slots = Enumerable.Range(0, 1000).Select(_ => ServerDefaults.SpreadSchedule(random)).Distinct().ToList();
        Assert.Equal(48, slots.Count);
        Assert.All(slots, schedule =>
        {
            Assert.Equal(ScheduleKind.Daily, schedule.Kind);
            Assert.InRange(schedule.Hour, 1, 4);
            Assert.InRange(schedule.Minute, 0, 55);
            Assert.Equal(0, schedule.Minute % 5);
        });
    }

    [Theory]
    [InlineData("system", true)]
    [InlineData("1-a", true)]
    [InlineData("a1234567890123456789012345678901", true)]
    [InlineData("a12345678901234567890123456789012", false)]
    [InlineData("../root", false)]
    [InlineData("root/", false)]
    [InlineData("-a", false)]
    [InlineData("A", false)]
    [InlineData("é", false)]
    [InlineData("a\n", false)]
    [InlineData("", false)]
    public void BackupNamesAreSafePathComponents(string value, bool valid) =>
        Assert.Equal(valid, BackupOptions.ValidName(value));

    [Theory]
    [InlineData("manual", "manual")]
    [InlineData("hourly", "hourly")]
    [InlineData("daily@04:55", "daily")]
    [InlineData("weekly@fri@21:20", "weekly")]
    [InlineData("cron@0 1 * * *", "custom")]
    [InlineData("daily@24:00", null)]
    [InlineData("daily@4:00", null)]
    [InlineData("weekly@fri@01:60", null)]
    [InlineData("weekly@1@01:00", null)]
    [InlineData("cron@* * * * *", null)]
    [InlineData("cron@0 1 31 2 *", null)]
    [InlineData("cron@invalid", null)]
    public void ScheduleSyntaxHonoursCoreFrequencyLimits(string value, string? kind) =>
        Assert.Equal(kind, BackupOptions.ParseSchedule(value, TimeProvider.System)?.Kind.ToString().ToLowerInvariant());

    [Theory]
    [InlineData("login --accept-telemetry")]
    [InlineData("logout --server=https://example.test")]
    [InlineData("setup --save-key-to=file --import-key-file=-")]
    [InlineData("setup --name a --name b")]
    [InlineData("setup --folder")]
    [InlineData("setup -b other")]
    public void RejectsConflictingAndDeferredOptions(string input) =>
        Assert.NotNull(CommandLine.Parse(input.Split(' ')).Error);

    [Theory]
    [InlineData("setup --run-now --start-service", true)]
    [InlineData("backup add work --folder /srv --run-now", true)]
    [InlineData("run --all --detach", true)]
    [InlineData("status --follow --check", true)]
    [InlineData("cancel -b work", true)]
    [InlineData("daemon", true)]
    [InlineData("status --detach", false)]
    [InlineData("restore latest --target /srv --detach", false)]
    [InlineData("run --follow", false)]
    [InlineData("cancel --run-now", false)]
    [InlineData("daemon --json", false)]
    [InlineData("login --start-service", false)]
    public void ServiceOptionsAreScopedToTheirCommands(string input, bool valid) =>
        Assert.Equal(valid, CommandLine.Parse(input.Split(' ')).Error is null);

    [Fact]
    public async Task PublishingAKeyNeverReplacesAnExistingPath()
    {
        var folder = Directory.CreateTempSubdirectory("futo-key-");
        try
        {
            var path = Path.Combine(folder.FullName, "file");
            await OwnerOnlyFile.WriteAsync(path, "original", overwrite: false);
            await Assert.ThrowsAnyAsync<IOException>(() => OwnerOnlyFile.WriteAsync(path, "new", overwrite: false));
            Assert.Equal("original", File.ReadAllText(path));
            Assert.Single(folder.GetFiles());
        }
        finally
        {
            folder.Delete(recursive: true);
        }
    }
}
