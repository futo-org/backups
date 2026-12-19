namespace FutoBackups.Linux.Tests;

public sealed class PrivateBusTests
{
    [Fact]
    public async Task ADaemonThatCannotListenLeavesNothingBehind()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        var root = Directory.CreateTempSubdirectory("futo-bus-test-").FullName;
        try
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => PrivateBus.StartAsync($"unix:path={Path.Combine(root, "missing", "socket")}", root));

            Assert.Empty(Directory.EnumerateFileSystemEntries(root));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }
}
