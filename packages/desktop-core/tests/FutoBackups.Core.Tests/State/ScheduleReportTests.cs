using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.State;

public class ScheduleReportTests
{
    private static readonly TimeZoneInfo Paris = TimeZoneInfo.FindSystemTimeZoneById("Europe/Paris");
    private static readonly TimeZoneInfo RomanceStandardTime = TimeZoneInfo.CreateCustomTimeZone("Romance Standard Time", TimeSpan.FromHours(1), "Romance Standard Time", "Romance Standard Time");

    private static AppConfig Config(Schedule schedule) => AppConfig.Defaults("test-pc", @"C:\Users\test", DesktopPlatform.Windows) with { Schedule = schedule };

    [Fact]
    public void ReportsTheScheduleInItsIanaTimeZone()
    {
        var report = ScheduleReport.For(Config(Schedule.Daily(12, 0)), Paris);

        Assert.Equal(new ScheduleReport([new ScheduleEntry("0 12 * * *", "Europe/Paris")], false, 0), report);
    }

    [Fact]
    public void ConvertsAWindowsTimeZoneToItsIanaName()
    {
        var report = ScheduleReport.For(Config(Schedule.Daily(12, 0)), RomanceStandardTime);

        Assert.Equal("Europe/Paris", Assert.Single(report!.Schedules).Timezone);
    }

    [Fact]
    public void ReportsManualBackupsWithoutSchedules() =>
        Assert.Empty(ScheduleReport.For(Config(Schedule.Manual), Paris)!.Schedules);

    [Fact]
    public void ReportsAPausedSchedule() =>
        Assert.True(ScheduleReport.For(Config(Schedule.Hourly) with { SchedulePaused = true }, Paris)!.Paused);

    [Fact]
    public void AddsTheDaysConditionsMayHoldABackupBack()
    {
        var config = Config(Schedule.Hourly) with { Conditions = new BackupConditions { Power = true, RunAnywayAfterDays = 3 } };

        Assert.Equal(3 * 86_400, ScheduleReport.For(config, Paris)!.GraceSeconds);
    }

    [Fact]
    public void CapsTheGraceWhenConditionsWaitIndefinitely()
    {
        var config = Config(Schedule.Hourly) with { Conditions = new BackupConditions { Ethernet = true, RunAnywayAfterDays = null } };

        Assert.Equal(ScheduleReport.MaximumGraceSeconds, ScheduleReport.For(config, Paris)!.GraceSeconds);
    }

    [Fact]
    public void IgnoresTheRunAnywayDelayWithoutConditions()
    {
        var config = Config(Schedule.Hourly) with { Conditions = new BackupConditions { RunAnywayAfterDays = 14 } };

        Assert.Equal(0, ScheduleReport.For(config, Paris)!.GraceSeconds);
    }

    [Theory]
    [InlineData(30_000, ScheduleReport.MaximumGraceSeconds)]
    [InlineData(int.MaxValue, ScheduleReport.MaximumGraceSeconds)]
    [InlineData(-5, 0)]
    public void ClampsTheRunAnywayDelayBeforeConvertingIt(int days, int expected)
    {
        var config = Config(Schedule.Hourly) with { Conditions = new BackupConditions { Power = true, RunAnywayAfterDays = days } };

        Assert.Equal(expected, ScheduleReport.For(config, Paris)!.GraceSeconds);
    }
}
