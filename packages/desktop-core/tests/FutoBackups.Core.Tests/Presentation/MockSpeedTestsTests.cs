using FutoBackups.Presentation.Mock;

namespace FutoBackups.Core.Tests.Presentation;

public sealed class MockSpeedTestsTests
{
    [Fact]
    public void MoreConnectionsAreFasterFromTheFirstOne()
    {
        int[] counts = [1, 2, 4, 8, 16, 32, 128];

        foreach (var speeds in new[] { counts.Select(MockSpeedTests.UploadSpeed), counts.Select(MockSpeedTests.DownloadSpeed) })
        {
            Assert.All(speeds, speed => Assert.True(speed > 0));
            Assert.All(speeds.Zip(speeds.Skip(1)), pair => Assert.True(pair.Second > pair.First));
        }
    }
}
