using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.Models;

[CollectionDefinition(nameof(SystemTimeZone), DisableParallelization = true)]
public sealed class SystemTimeZone;

[Collection(nameof(SystemTimeZone))]
public sealed class AppModelTimeZoneTests : IDisposable
{
    private readonly string? originalZone = Environment.GetEnvironmentVariable("TZ");

    public void Dispose() => UseZone(originalZone);

    private static void UseZone(string? zone)
    {
        Environment.SetEnvironmentVariable("TZ", zone);
        TimeZoneInfo.ClearCachedData();
    }

    [Fact]
    public async Task ARunningAppSchedulesInTheTimeZoneTheSystemChangesTo()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Only Linux takes the local time zone from TZ, so only there can a test change it.");
        UseZone("Europe/London");
        var model = await new AppWorld().SignedInAsync();
        var now = DateTimeOffset.Now;
        model.UpdateConfig(config => config with { Schedule = Schedule.Daily(11, 50), LastRun = new RunRecord { StartedAt = now, FinishedAt = now, Status = BackupStatus.Complete } });
        model.Tick();
        var inLondon = Assert.NotNull(model.NextRun);
        Assert.Equal(new TimeSpan(11, 50, 0), inLondon.TimeOfDay);
        Assert.Equal(TimeZoneInfo.FindSystemTimeZoneById("Europe/London").GetUtcOffset(inLondon), inLondon.Offset);

        Environment.SetEnvironmentVariable("TZ", "America/New_York");
        model.Tick();

        var inNewYork = Assert.NotNull(model.NextRun);
        Assert.Equal(new TimeSpan(11, 50, 0), inNewYork.TimeOfDay);
        Assert.Equal(TimeZoneInfo.FindSystemTimeZoneById("America/New_York").GetUtcOffset(inNewYork), inNewYork.Offset);
    }
}
