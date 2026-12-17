using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class OsReleaseTests
{
    [Fact]
    public void QuotedAndUnquotedValuesAreRead() =>
        Assert.Equal(
            new OsRelease("ubuntu", "24.04", "Ubuntu 24.04.3 LTS"),
            OsRelease.Parse("PRETTY_NAME=\"Ubuntu 24.04.3 LTS\"\nNAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nID=ubuntu\n# comment\n"));

    [Fact]
    public void ARollingReleaseWithoutAVersionStillHasAnId() =>
        Assert.Equal(new OsRelease("arch", string.Empty, "Arch Linux"), OsRelease.Parse("NAME='Arch Linux'\nPRETTY_NAME='Arch Linux'\nID=arch\n"));

    [Fact]
    public void AnEmptyFileFallsBackToGenericLinux() =>
        Assert.Equal(new OsRelease("linux", string.Empty, "Linux"), OsRelease.Parse(string.Empty));

    [Theory]
    [InlineData(@"PRETTY_NAME=""Example \""Workstation\""""", @"Example ""Workstation""")]
    [InlineData(@"PRETTY_NAME=""C:\\Linux \$5 \`x\`""", @"C:\Linux $5 `x`")]
    [InlineData(@"PRETTY_NAME=""Keep \n and $HOME""", @"Keep \n and $HOME")]
    [InlineData(@"PRETTY_NAME='Back\slash \$HOME'", @"Back\slash \$HOME")]
    [InlineData(@"PRETTY_NAME=Plain\ Name", "Plain Name")]
    public void ShellEscapesAreDecodedByQuotingMode(string line, string expected) =>
        Assert.Equal(expected, OsRelease.Parse(line + "\n").PrettyName);
}
