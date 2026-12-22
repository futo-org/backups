using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.SpeedTests;

public sealed class AutomaticSpeedTestsTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 20, 9, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset LongAgo = Start.AddDays(-30);

    private readonly string file = Path.Combine(Directory.CreateTempSubdirectory("futo-automatic-").FullName, "config", AutomaticSpeedTests.FileName);
    private readonly SetClock clock = new(Start);
    private int claims;

    private AutomaticSpeedTests Tests(double random = 0.5) => new(file, () => new Claim(this), clock, new SetRandom(random));

    [Fact]
    public void ANewInstallTestsRightAway() => Assert.True(Tests().IsDue(Start.AddMinutes(-10)));

    [Fact]
    public void AnExistingInstallWaitsForARandomTimeInTheFirstDay()
    {
        var tests = Tests(random: 0.5);

        Assert.False(tests.IsDue(LongAgo));
        clock.Now = Start.AddHours(11.9);
        Assert.False(tests.IsDue(LongAgo));
        clock.Now = Start.AddHours(12);
        Assert.True(tests.IsDue(LongAgo));
    }

    [Fact]
    public void TheChosenTimeSurvivesARestart()
    {
        Assert.False(Tests(random: 0.25).IsDue(LongAgo));

        clock.Now = Start.AddHours(6);

        Assert.True(Tests(random: 0.99).IsDue(LongAgo));
    }

    [Fact]
    public void ATestThatDidNotFinishIsTriedAgainAFewHoursLater()
    {
        var tests = Tests(random: 0);
        Assert.True(tests.IsDue(LongAgo));

        tests.TryBegin()!.Dispose();

        Assert.False(tests.IsDue(LongAgo));
        clock.Now = Start.AddHours(3);
        Assert.True(tests.IsDue(LongAgo));
        Assert.True(Tests().IsDue(LongAgo));
    }

    [Fact]
    public void AFinishedTestNeverRunsAgain()
    {
        var tests = Tests(random: 0);
        Assert.True(tests.IsDue(LongAgo));
        tests.TryBegin()!.Dispose();
        tests.Finish();

        clock.Now = Start.AddYears(1);

        Assert.False(tests.IsDue(LongAgo));
        Assert.False(Tests().IsDue(LongAgo));
    }

    [Fact]
    public void AfterAResetTheNextAccountGetsItsOwnTest()
    {
        var tests = Tests(random: 0);
        Assert.True(tests.IsDue(LongAgo));
        tests.TryBegin()!.Dispose();
        tests.Finish();

        File.Delete(file);
        tests.Forget();

        Assert.True(tests.IsDue(Start));
    }

    [Fact]
    public void AnotherProcessThatFinishedOrBeganItFirstIsNoticed()
    {
        var first = Tests(random: 0);
        var second = Tests(random: 0);
        Assert.True(first.IsDue(LongAgo));
        Assert.True(second.IsDue(LongAgo));

        first.TryBegin()!.Dispose();

        Assert.Null(second.TryBegin());
        first.Finish();
        clock.Now = Start.AddHours(4);
        Assert.Null(second.TryBegin());
        Assert.Equal(0, claims);
    }

    [Fact]
    public void OnlyOneProcessOnTheMachineTestsAtATime()
    {
        var name = $"futo-speed-{Guid.NewGuid():N}";
        using (var claim = MachineClaim.TryTake(name))
        {
            Assert.NotNull(claim);
            Assert.Null(MachineClaim.TryTake(name));
        }

        using var next = MachineClaim.TryTake(name);
        Assert.NotNull(next);
    }

    [Fact]
    public void ATestDoesNotBeginWhileAnotherProcessHoldsTheMachine()
    {
        var held = false;
        var tests = new AutomaticSpeedTests(file, () => held ? null : new Claim(this), clock, new SetRandom(0));
        Assert.True(tests.IsDue(LongAgo));
        held = true;

        Assert.Null(tests.TryBegin());

        Assert.True(tests.IsDue(LongAgo));
    }

    [Fact]
    public void AnotherProcessThatPlansOrFinishesFirstIsNotOverwritten()
    {
        var held = true;
        var late = new AutomaticSpeedTests(file, () => held ? null : new Claim(this), clock, new SetRandom(0));
        Assert.False(late.IsDue(LongAgo));
        Assert.False(File.Exists(file));
        var racing = new AutomaticSpeedTests(file, () =>
        {
            Tests().Finish();
            return new Claim(this);
        }, clock, new SetRandom(0));

        Assert.False(racing.IsDue(LongAgo));
        held = false;
        Assert.False(late.IsDue(LongAgo));
        Assert.Equal(0, claims);
    }

    [Fact]
    public void ATestDoesNotBeginWhenItCannotBeRemembered()
    {
        var tests = Tests(random: 0);
        Assert.True(tests.IsDue(LongAgo));
        Directory.CreateDirectory(file + ".tmp");

        Assert.Null(tests.TryBegin());

        Assert.Equal(0, claims);
    }

    [Fact]
    public void ADamagedFileStartsOver()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, "{");

        Assert.True(Tests(random: 0).IsDue(LongAgo));
    }

    [Theory]
    [InlineData(false, 0, false, false, true)]
    [InlineData(true, 0, false, false, false)]
    [InlineData(false, 500_000, false, false, false)]
    [InlineData(false, 0, true, true, false)]
    [InlineData(false, 0, true, false, true)]
    public void AMeteredConnectionAnUploadLimitAndTheBackupConditionsHoldItBack(bool metered, long limit, bool needsPower, bool onBattery, bool allowed)
    {
        var config = AppConfig.Defaults("test-pc", "/home/test", DesktopPlatform.Current) with
        {
            Throttle = new Throttle(limit),
            Conditions = new BackupConditions { Power = needsPower },
        };
        var machine = new MachineState(!onBattery, true, metered, true, []);

        Assert.Equal(allowed, AutomaticSpeedTests.Allows(config, machine));
    }

    private sealed class Claim : IDisposable
    {
        private readonly AutomaticSpeedTestsTests owner;

        public Claim(AutomaticSpeedTestsTests owner)
        {
            this.owner = owner;
            owner.claims++;
        }

        public void Dispose() => owner.claims--;
    }

    private sealed class SetClock(DateTimeOffset start) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = start;

        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class SetRandom(double value) : Random
    {
        public override double NextDouble() => value;
    }
}
