using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.Engine;

public class BackupConnectionsTests
{
    private const long KiB = 1024;
    private const long MiB = 1024 * KiB;

    private static int BackupConnections(Throttle throttle, int discovered, int packSizeMiB = 16, int? chosen = null)
    {
        var config = EngineFixture.Config with { Throttle = throttle, UploadConnections = chosen };
        var connections = BackupEngine.ResolvedConnections(config, new ServerConfig(packSizeMiB, $"{discovered}"), 4);
        return BackupEngine.BackupConnections(config, new ResticContext("repository", "password", "cache", connections, packSizeMiB));
    }

    private static EngineFixture Fixture(int packSizeMiB = 16) => new(platform: DesktopPlatform.Current, configure: environment => environment with
    {
        Discover = (_, _) => Task.FromResult(new ServerInfo(new Uri("https://api.example/"), packSizeMiB, "16")),
    });

    private static string ConnectionsOf(ResticInvocation invocation)
    {
        var arguments = invocation.Arguments.ToList();
        return arguments[arguments.IndexOf("--option") + 1];
    }

    private static IEnumerable<(string Command, string Connections)> ConnectionsByCommand(EngineFixture fixture) =>
        fixture.Restic.Invocations.Where(invocation => invocation.Arguments[0] != "version").Select(invocation => (invocation.Arguments[0], ConnectionsOf(invocation)));

    [Theory]
    [InlineData(-1, 16, 16)]
    [InlineData(0, 16, 16)]
    [InlineData(1, 16, 2)]
    [InlineData(512 * KiB, 16, 2)]
    [InlineData(1 * MiB, 16, 2)]
    [InlineData(4 * MiB, 16, 2)]
    [InlineData(4 * MiB + KiB, 16, 3)]
    [InlineData(6 * MiB, 16, 3)]
    [InlineData(10 * MiB, 16, 5)]
    [InlineData(32 * MiB, 16, 16)]
    [InlineData(100 * MiB, 16, 16)]
    [InlineData(100 * MiB, 64, 50)]
    [InlineData(UploadLimit.MaxKilobytesPerSecond * KiB, 16, 16)]
    [InlineData(long.MaxValue, 16, 16)]
    [InlineData(10 * MiB, 3, 3)]
    [InlineData(1 * MiB, 1, 1)]
    public void ALimitedBackupUsesOnlyTheConnectionsTheLimitKeepsBusy(long bytesPerSec, int discovered, int expected) =>
        Assert.Equal(expected, BackupConnections(new Throttle(bytesPerSec), discovered));

    [Theory]
    [InlineData(6 * MiB, 4, 12)]
    [InlineData(10 * MiB, 64, 2)]
    [InlineData(32 * MiB, 64, 4)]
    [InlineData(100 * MiB, 64, 13)]
    [InlineData(UploadLimit.MaxKilobytesPerSecond * KiB, 128, 16)]
    public void ALimitedBackupUsesConnectionsToSuitThePackSize(long bytesPerSec, int packSizeMiB, int expected) =>
        Assert.Equal(expected, BackupConnections(new Throttle(bytesPerSec), 16, packSizeMiB));

    [Theory]
    [InlineData("22:00-07:00", 16)]
    [InlineData("09:00-17:00", 16)]
    [InlineData("00:00-00:00", 16)]
    [InlineData("", 2)]
    [InlineData("garbage", 2)]
    [InlineData("22:00-25:00", 2)]
    public void OnlyReadableQuietHoursLeaveALimitedBackupItsConnections(string quietHours, int expected) =>
        Assert.Equal(expected, BackupConnections(new Throttle(MiB, quietHours), 16));

    [Theory]
    [InlineData(12)]
    [InlineData(1)]
    public void AChosenConnectionCountIsKeptUnderALimit(int chosen) =>
        Assert.Equal(chosen, BackupConnections(new Throttle(MiB), 16, chosen: chosen));

    [Fact]
    public async Task OnlyTheBackupCommandOfALimitedRunUsesFewerConnections()
    {
        var fixture = Fixture();

        await fixture.Engine.BackupAsync(EngineFixture.Config with { Throttle = new Throttle(MiB) }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(
            [("unlock", "rest.connections=16"), ("backup", "rest.connections=2"), ("forget", "rest.connections=16"), ("stats", "rest.connections=16")],
            ConnectionsByCommand(fixture));
    }

    [Theory]
    [InlineData("version", 0, MiB, "rest.connections=2")]
    [InlineData("version", MiB, 0, "rest.connections=16")]
    [InlineData("unlock", 0, MiB, "rest.connections=2")]
    [InlineData("unlock", MiB, 0, "rest.connections=16")]
    public async Task ALimitChangedWhileTheBackupStartsDecidesItsConnections(string during, long startedWith, long changedTo, string expected)
    {
        var fixture = Fixture();
        fixture.Restic.Handler = async (invocation, _, _) =>
        {
            if (invocation.Arguments[0] == during)
            {
                await fixture.Engine.UpdateThrottleAsync(new Throttle(changedTo));
            }

            return new ResticResult(0, string.Empty, string.Empty);
        };

        await fixture.Engine.BackupAsync(EngineFixture.Config with { Throttle = new Throttle(startedWith) }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Contains(("backup", expected), ConnectionsByCommand(fixture));
    }

    [Fact]
    public async Task ARestoreUnderAnUploadLimitKeepsEveryConnection()
    {
        var fixture = Fixture();
        var target = Directory.CreateTempSubdirectory("futo-restore-").FullName;
        var documents = OperatingSystem.IsWindows() ? @"C:\Users\test\Documents" : "/home/test/Documents";

        await fixture.Engine.RestoreAsync(EngineFixture.Config with { Throttle = new Throttle(MiB) }, "snap", RestorePlan.Items([documents], target, PathStyle.Current), _ => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal([("restore", "rest.connections=16")], ConnectionsByCommand(fixture));
        Directory.Delete(target, true);
    }

    [Fact]
    public async Task ALimitedBackupCountsConnectionsForThePackSizeResticIsGiven()
    {
        var fixture = Fixture(packSizeMiB: 1);

        await fixture.Engine.BackupAsync(EngineFixture.Config with { Throttle = new Throttle(6 * MiB) }, _ => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        Assert.Equal("4", backup.Arguments[backup.Arguments.ToList().IndexOf("--pack-size") + 1]);
        Assert.Equal("rest.connections=12", ConnectionsOf(backup));
    }
}
