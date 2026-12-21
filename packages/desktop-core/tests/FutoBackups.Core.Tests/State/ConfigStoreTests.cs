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
    public void AnUpgradeRecoversCompleteBackupHistoryOnceForTheOriginalRepository()
    {
        var store = new ConfigStore(FilePath);
        var finished = DateTimeOffset.Now.AddDays(-2);
        var failed = new RunRecord { Status = BackupStatus.Failed, StartedAt = finished.AddDays(1), FinishedAt = finished.AddDays(1) };
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with
        {
            RepositoryId = "original",
            LastRun = failed,
            Runs = [RunEntry.FromBackup(failed, null, null), new RunEntry(RunKind.Backup, BackupStatus.Complete, finished.AddHours(-1), finished)],
        };
        var previous = System.Text.Json.Nodes.JsonNode.Parse(JsonSerializer.Serialize(config, ConfigStore.JsonOptions))!.AsObject();
        previous.Remove("lastSuccessfulBackup");
        Directory.CreateDirectory(directory);
        File.WriteAllText(FilePath, previous.ToJsonString());

        var loaded = store.Load("pc", Home, DesktopPlatform.Windows);
        Assert.Equal(finished, loaded.LastComplete);
        store.Save(loaded with { Runs = null });
        Assert.Equal(finished, store.Load("pc", Home, DesktopPlatform.Windows).LastComplete);
        store.Save(config with { RepositoryId = "new" });
        Assert.Null(store.Load("pc", Home, DesktopPlatform.Windows).LastComplete);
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
