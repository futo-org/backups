using System.Text.Json;

using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.State;

public sealed class ConfigStoreTests : IDisposable
{
    private const string Home = @"C:\Users\test";
    private readonly string directory = Path.Combine(Path.GetTempPath(), $"futo-config-{Guid.NewGuid():N}");

    private string FilePath => Path.Combine(directory, "config.json");

    public void Dispose()
    {
        if (Directory.Exists(directory)) Directory.Delete(directory, true);
    }

    internal const string ReleasedFutoConfig = """
        {
          "serverURL": "https://meta.futo.cloud/.well-known/yucca.json",
          "folders": [
            "C:\\Users\\test\\Documents"
          ],
          "excludes": [
            "C:\\Users\\test\\AppData\\Local\\Temp"
          ],
          "schedule": {
            "kind": "daily",
            "weekday": "sunday",
            "hour": 13,
            "minute": 20
          },
          "schedulePaused": false,
          "throttle": {
            "bytesPerSec": 1048576,
            "quietHours": "22:00-06:00"
          },
          "host": "test-pc",
          "repositoryId": "repo-1",
          "lastRun": {
            "startedAt": "2026-12-01T13:20:00+00:00",
            "finishedAt": "2026-12-01T13:24:10+00:00",
            "status": "failed",
            "message": "Could not connect to futo.cloud."
          },
          "scheduleAnchor": "2026-11-01T10:00:00+00:00",
          "recoveryKeyConfirmedAt": "2026-11-01T10:00:00+00:00",
          "telemetryConsentedAt": "2026-11-01T10:00:00+00:00",
          "alphaAcknowledgedAt": "2026-11-01T10:00:00+00:00",
          "onboardingCompletedAt": "2026-11-01T10:05:00+00:00",
          "excludeDefaultsVersion": 3,
          "repositoriesByServer": {
            "http://localhost:3020/api/meta": {
              "id": "dev-repo"
            }
          },
          "failureNotifiedAt": "2026-12-01T13:24:10+00:00",
          "failureNotificationsEnabled": true,
          "runs": [
            {
              "kind": "backup",
              "status": "failed",
              "startedAt": "2026-12-01T13:20:00+00:00",
              "finishedAt": "2026-12-01T13:24:10+00:00",
              "message": "Could not connect to futo.cloud."
            }
          ],
          "conditions": {
            "power": true,
            "ethernet": false,
            "externalDisplay": false
          },
          "keepAwake": true,
          "writeOnce": false
        }
        """;

    [Fact]
    public void AConfigFromTheReleasedFutoOnlyAppLoadsWithFutoOnAndS3Off()
    {
        Directory.CreateDirectory(directory);
        File.WriteAllText(FilePath, ReleasedFutoConfig);
        var store = new ConfigStore(FilePath);

        var config = store.Load("other", Home, DesktopPlatform.Windows);

        Assert.Equal([BackupDestination.Futo], config.Destinations(true));
        Assert.Empty(config.Destinations(false));
        Assert.Null(config.S3);
        Assert.Null(config.S3Repository);
        Assert.False(config.UsesS3);
        Assert.Null(config.DestinationOrder);
        Assert.Equal(DestinationOrder.FutoFirst, config.BackupOrder);
        Assert.Equal("repo-1", config.RepositoryFor(BackupDestination.Futo));
        Assert.Equal(BackupStatus.Failed, config.LastRunFor(BackupDestination.Futo)?.Status);
        Assert.Equal(config.LastRun, config.CombinedLastRun(config.Destinations(true)));
        Assert.NotNull(config.FailureNotifiedAtFor(BackupDestination.Futo));
        Assert.Equal(BackupDestination.Futo, config.Runs!.Single().Target);
        Assert.Equal("dev-repo", config.RepositoriesByServer!["http://localhost:3020/api/meta"].Id);
        Assert.Equal(DateTimeOffset.Parse("2026-12-01T13:20:00+00:00", System.Globalization.CultureInfo.InvariantCulture), config.ScheduleReference);

        store.Save(config);
        var saved = File.ReadAllText(FilePath);
        Assert.DoesNotContain("\"s3", saved, StringComparison.Ordinal);
        Assert.DoesNotContain("destination", saved, StringComparison.Ordinal);
        Assert.Equal(saved, JsonSerializer.Serialize(store.Load("other", Home, DesktopPlatform.Windows), ConfigStore.JsonOptions));
    }

    [Fact]
    public void AConfigWithBothDestinationsButNoOrderBacksUpToFutoFirst()
    {
        Directory.CreateDirectory(directory);
        var withS3 = ReleasedFutoConfig.TrimEnd().TrimEnd('}') + """
            ,
              "s3": { "endpoint": "https://s3.example.com", "region": "", "bucket": "bucket", "prefix": "", "accessKeyId": "AKID" },
              "s3Repository": { "repositoryId": "s3-repo" }
            }
            """;
        File.WriteAllText(FilePath, withS3);

        var config = new ConfigStore(FilePath).Load("other", Home, DesktopPlatform.Windows);

        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], config.Destinations(true));
        Assert.False(config.S3!.InsecureTls);
        Assert.Null(config.DestinationOrder);
        Assert.Equal(DestinationOrder.FutoFirst, config.BackupOrder);
        Assert.True(config.BackupOrder.IsSequential());
        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], config.BackupOrder.Arrange(config.Destinations(true)));
    }

    [Theory]
    [InlineData(DestinationOrder.FutoFirst, "futoFirst")]
    [InlineData(DestinationOrder.S3First, "s3First")]
    [InlineData(DestinationOrder.Together, "together")]
    public void TheChosenOrderIsSavedAndLoadsBack(DestinationOrder order, string stored)
    {
        var store = new ConfigStore(FilePath);

        store.Save(AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { DestinationOrder = order });

        Assert.Contains($"\"destinationOrder\": \"{stored}\"", File.ReadAllText(FilePath), StringComparison.Ordinal);
        Assert.Equal(order, store.Load("pc", Home, DesktopPlatform.Windows).BackupOrder);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void TheCertificateChoiceIsSavedWithTheS3StorageAndLoadsBack(bool insecureTls)
    {
        var store = new ConfigStore(FilePath);

        store.Save(AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { S3 = EngineFixture.S3Storage with { InsecureTls = insecureTls } });
        var saved = File.ReadAllText(FilePath);

        Assert.Equal(insecureTls, store.Load("pc", Home, DesktopPlatform.Windows).S3?.InsecureTls);
        Assert.Equal(insecureTls, saved.Contains("\"insecureTls\": true", StringComparison.Ordinal));
        Assert.Equal(insecureTls, saved.Contains("insecureTls", StringComparison.Ordinal));
    }

    [Fact]
    public void AMissingFileLoadsTheDefaults()
    {
        var config = new ConfigStore(FilePath).Load("pc", Home, DesktopPlatform.Windows);

        Assert.Equal("pc", config.Host);
        Assert.Equal(Exclusions.Defaults(Home, DesktopPlatform.Windows), config.Excludes);
    }

    [Fact]
    public void ASavedConfigNamesItsEnumsInCamelCase()
    {
        var at = DateTimeOffset.Parse("2026-11-27T10:15:30Z", System.Globalization.CultureInfo.InvariantCulture);
        var store = new ConfigStore(FilePath);

        store.Save(AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with
        {
            Schedule = Schedule.Weekly(DayOfWeek.Friday, 14, 30),
            LastRun = new RunRecord { StartedAt = at, FinishedAt = at, Status = BackupStatus.Warn },
            Runs = [new RunEntry(RunKind.Restore, BackupStatus.Cancelled, at, at)],
        });
        var json = File.ReadAllText(FilePath);

        Assert.Contains("\"kind\": \"weekly\"", json, StringComparison.Ordinal);
        Assert.Contains("\"weekday\": \"friday\"", json, StringComparison.Ordinal);
        Assert.Contains("\"status\": \"warn\"", json, StringComparison.Ordinal);
        Assert.Contains("\"kind\": \"restore\"", json, StringComparison.Ordinal);
        Assert.Contains("\"status\": \"cancelled\"", json, StringComparison.Ordinal);
        Assert.Equal(RunKind.Restore, Assert.Single(store.Load("pc", Home, DesktopPlatform.Windows).Runs!).Kind);
    }

    [Fact]
    public void ASavedConfigLoadsBackTheSame()
    {
        var store = new ConfigStore(FilePath);
        var saved = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { RepositoryId = "repo-1", Folders = [@"C:\Data"], Throttle = new Throttle(2048, "22:00-06:00") };

        store.Save(saved);
        var loaded = store.Load("other", Home, DesktopPlatform.Windows);

        Assert.Equal("repo-1", loaded.RepositoryId);
        Assert.Equal([@"C:\Data"], loaded.Folders);
        Assert.Equal(saved.Throttle, loaded.Throttle);
        Assert.Equal(saved.Schedule, loaded.Schedule);
        Assert.False(File.Exists(FilePath + ".tmp"));
    }

    [Fact]
    public void ABackupRememberedForAnotherServerKeepsWhetherItIsWriteOnce()
    {
        var store = new ConfigStore(FilePath);
        var server = new Uri("https://other.example/");

        store.Save((AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { RepositoryId = "repo-1", WriteOnce = true }).SwitchingServer(server));
        var other = store.Load("pc", Home, DesktopPlatform.Windows);
        var back = other.SwitchingServer(AppConfig.ProductionServerUrl);

        Assert.False(other.IsWriteOnce);
        Assert.Equal("repo-1", back.RepositoryId);
        Assert.True(back.IsWriteOnce);
    }

    [Fact]
    public void AFileHoldingNullFailsToLoad()
    {
        Directory.CreateDirectory(directory);
        File.WriteAllText(FilePath, "null");

        Assert.Throws<JsonException>(() => new ConfigStore(FilePath).Load("pc", Home, DesktopPlatform.Windows));
    }

    [Fact]
    public void AnUnreadableFileIsMovedAsideWithTheTimeInItsName()
    {
        Directory.CreateDirectory(directory);
        File.WriteAllText(FilePath, "{");

        var moved = new ConfigStore(FilePath).MoveAside(new DateTimeOffset(2026, 11, 27, 10, 15, 30, TimeSpan.Zero));

        Assert.Equal($"{FilePath}.corrupt-2026-11-27T101530Z", moved);
        Assert.Equal("{", File.ReadAllText(moved!));
        Assert.False(File.Exists(FilePath));
    }

    [Fact]
    public void DiskSnapshotsStayOnUnlessTurnedOffAndTheChoiceIsKept()
    {
        Directory.CreateDirectory(directory);
        File.WriteAllText(FilePath, """{"host":"pc"}""");
        var store = new ConfigStore(FilePath);

        Assert.True(store.Load("pc", Home, DesktopPlatform.Windows).UsesDiskSnapshots);

        store.Save(store.Load("pc", Home, DesktopPlatform.Windows) with { UsesDiskSnapshots = false });

        Assert.Contains("\"usesDiskSnapshots\": false", File.ReadAllText(FilePath), StringComparison.Ordinal);
        Assert.False(store.Load("pc", Home, DesktopPlatform.Windows).UsesDiskSnapshots);
    }

    [Fact]
    public void TheAccountOwningEachServersBackupIsSavedAndLoadedBack()
    {
        var store = new ConfigStore(FilePath);
        var other = new Uri("https://backups.example.com/.well-known/yucca.json");

        store.Save((AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { RepositoryId = "repo-1", AccountId = "user-1" }).SwitchingServer(other) with { RepositoryId = "repo-2", AccountId = "user-2" });
        var loaded = store.Load("pc", Home, DesktopPlatform.Windows);

        Assert.Contains("\"accountId\": \"user-1\"", File.ReadAllText(FilePath), StringComparison.Ordinal);
        Assert.Equal("user-2", loaded.AccountId);
        Assert.Equal("user-1", loaded.SwitchingServer(AppConfig.ProductionServerUrl).AccountId);
    }
}
