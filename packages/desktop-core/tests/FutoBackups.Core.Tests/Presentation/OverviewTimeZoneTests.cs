using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Core.Tests.Presentation;

[Collection(nameof(SystemTimeZone))]
public sealed class OverviewTimeZoneTests
{
    [Fact]
    public async Task ASavedCronWarningFollowsTheOccurrenceWindowOnTheOpenOverview()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Only Linux takes the local time zone from TZ, so only there can a test change it.");
        var original = Environment.GetEnvironmentVariable("TZ");
        try
        {
            Environment.SetEnvironmentVariable("TZ", "Europe/Paris");
            TimeZoneInfo.ClearCachedData();
            using var model = await new AppWorld().SignedInAsync();
            model.SetSchedule(Schedule.Custom("30 2,3 * * *"));
            model.SetSchedulePaused(true);
            var now = new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
            using var overview = new OverviewViewModel(model, new FakeDialogs()) { Now = () => now };

            model.Tick();
            Assert.Empty(overview.CronMessage);
            var changed = new List<string?>();
            overview.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

            now = now.AddMonths(2);
            model.Tick();
            Assert.Equal(Text.ScheduleCronTooFrequent, overview.CronMessage);
            Assert.Contains(nameof(OverviewViewModel.CronMessage), changed);

            changed.Clear();
            now = now.AddMonths(1);
            model.Tick();
            Assert.Empty(overview.CronMessage);
            Assert.Contains(nameof(OverviewViewModel.CronMessage), changed);
        }
        finally
        {
            Environment.SetEnvironmentVariable("TZ", original);
            TimeZoneInfo.ClearCachedData();
        }
    }

    [Fact]
    public async Task ASavedCronWarningUpdatesOnTheOpenOverviewWhenTheTimeZoneChanges()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Only Linux takes the local time zone from TZ, so only there can a test change it.");
        var original = Environment.GetEnvironmentVariable("TZ");
        try
        {
            Environment.SetEnvironmentVariable("TZ", "UTC");
            TimeZoneInfo.ClearCachedData();
            var model = await new AppWorld().SignedInAsync();
            model.SetSchedule(model.Config.Schedule with { Kind = ScheduleKind.Custom, Cron = "30 2,3 * 3 *" });
            model.SetSchedulePaused(true);
            using var overview = new OverviewViewModel(model, new FakeDialogs());
            model.Tick();
            Assert.Empty(overview.CronMessage);
            var changed = new List<string?>();
            overview.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

            Environment.SetEnvironmentVariable("TZ", "Europe/Paris");
            model.Tick();

            Assert.Equal(Text.ScheduleCronTooFrequent, overview.CronMessage);
            Assert.Contains(nameof(OverviewViewModel.CronMessage), changed);
        }
        finally
        {
            Environment.SetEnvironmentVariable("TZ", original);
            TimeZoneInfo.ClearCachedData();
        }
    }
}
