using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class OperationSyntaxTests
{
    [Fact]
    public void OnlyOneLeadingExclamationMarkNegatesAnExclusion()
    {
        Assert.Equal("!cache", BackupOptions.NormalizeExclusion("!cache"));
        Assert.Throws<CommandFailure>(() => BackupOptions.NormalizeExclusion("!!cache"));
    }

    [Theory]
    [InlineData("run -b system")]
    [InlineData("snapshots")]
    [InlineData("history --limit 100")]
    [InlineData("--backup system ls latest /")]
    [InlineData("restore abc --target /tmp --path /one --path=/two")]
    [InlineData("pause")]
    [InlineData("resume")]
    [InlineData("folders add /one /two")]
    [InlineData("folders remove /two")]
    [InlineData("excludes add -- --pattern")]
    [InlineData("excludes reset")]
    [InlineData("retention 90d")]
    [InlineData("key show --yes")]
    [InlineData("key verify")]
    [InlineData("settings show")]
    [InlineData("settings disk-snapshots off")]
    [InlineData("settings throttle 100 --quiet-hours 22:00-07:00")]
    [InlineData("support on --runs 3 --include-paths --share-with-futo")]
    [InlineData("support logs")]
    [InlineData("speed-test")]
    [InlineData("speed-test --json --image /tmp/speed.png")]
    [InlineData("speed-test --image=speed.png --theme light")]
    public void AcceptsScopedOptions(string input) => Assert.Null(CommandLine.Parse(input.Split(' ')).Error);

    [Theory]
    [InlineData("run -b one --backup two")]
    [InlineData("run -b Bad")]
    [InlineData("restore latest")]
    [InlineData("restore --target /tmp")]
    [InlineData("restore a --target /one --target /two")]
    [InlineData("run --path /tmp")]
    [InlineData("doctor --runs 3")]
    [InlineData("setup --target /tmp")]
    [InlineData("history --limit 10 --limit 5")]
    [InlineData("snapshots --limit 1")]
    [InlineData("ls")]
    [InlineData("ls a b c")]
    [InlineData("schedule pause now")]
    [InlineData("folders add")]
    [InlineData("folders reset")]
    [InlineData("excludes remove")]
    [InlineData("key change")]
    [InlineData("key verify never-echo-this")]
    [InlineData("settings read-concurrency")]
    [InlineData("settings show --quiet-hours 12:00-17:00")]
    [InlineData("settings disk-snapshots true")]
    [InlineData("support on --runs")]
    [InlineData("support off --include-paths")]
    [InlineData("support logs --share-with-futo")]
    [InlineData("speed-test now")]
    [InlineData("speed-test -b system")]
    [InlineData("speed-test --image")]
    [InlineData("speed-test --theme light")]
    [InlineData("speed-test --image one.png --image two.png")]
    [InlineData("speed-test --image speed.png --theme blue")]
    [InlineData("run --image speed.png")]
    public void RejectsIncompleteOrMisplacedArguments(string input)
    {
        var error = CommandLine.Parse(input.Split(' ')).Error;
        Assert.NotNull(error);
        Assert.DoesNotContain("never-echo-this", error, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("manual")]
    [InlineData("hourly")]
    [InlineData("daily@01:04")]
    [InlineData("weekly@sun@13:01")]
    [InlineData("weekly@sat@23:59")]
    [InlineData("cron@0 8 * * *")]
    public void ScheduleOutputIsAValidInput(string value)
    {
        var schedule = Assert.IsType<Schedule>(BackupOptions.ParseSchedule(value, TimeProvider.System));
        Assert.Equal(value, BackupOptions.FormatSchedule(schedule));
    }

    [Fact]
    public void RoundTripsEveryRetentionPreset()
    {
        foreach (var preset in RetentionPresets.All)
        {
            Assert.Equal(preset, BackupOptions.ParseRetention(BackupOptions.FormatRetention(preset.Retention())));
        }
    }

    [Theory]
    [InlineData("off", "22:00-07:00")]
    [InlineData("1", "7:00-18:00")]
    [InlineData("1", "00:00-00:00")]
    [InlineData("1", "24:00-18:00")]
    [InlineData("1.5", null)]
    [InlineData("0", null)]
    [InlineData("10000001", null)]
    public void RejectsInvalidRatesAndHours(string rate, string? hours) =>
        Assert.Equal(2, Assert.Throws<CommandFailure>(() => OperationSyntax.Throttle(rate, hours)).Exit);
}
