using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.ResticWrapper;

public class ResticVersionTests
{
    [Theory]
    [InlineData("0.20.0+futo.5", 5)]
    [InlineData("0.20.0+futo.5.abc1234", 5)]
    [InlineData("0.20.0+futo.5.dev.abc1234", 5)]
    [InlineData("0.21.0+futo.12.1a2b3c4", 12)]
    [InlineData("0.20.0+futo.4", 4)]
    [InlineData("0.20.0+futo.5+futo.1234567", 5)]
    [InlineData("0.19.1+futo.3+futo.520db2d", 3)]
    [InlineData("0.19.1+futo.520db2d", 1)]
    [InlineData("0.19.1+futo.1234567", 1)]
    [InlineData("0.20.0", null)]
    [InlineData("", null)]
    public void TheFutoRevisionIsReadFromEveryStampedForm(string text, int? revision)
    {
        var version = ResticVersion.Parse(text);

        Assert.Equal(revision, version.FutoRevision);
        Assert.Equal(revision is not null, version.IsFuto);
        Assert.Equal(revision >= 5, version.StopsGracefully);
    }

    [Fact]
    public void AnUnknownVersionIsNeitherFutoNorGraceful() =>
        Assert.Equal((false, false), (ResticVersion.Unknown.IsFuto, ResticVersion.Unknown.StopsGracefully));
}
