using FutoBackups.Core.State;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Tests;

public sealed class RecoveryKeyCardTests
{
    private const string Key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    [Fact]
    public void AKeyLineCanBreakOnlyBetweenItsTwoHalves()
    {
        var lines = string.Join('\n', RepositoryKeys.DisplayLines(Key));

        var paired = RecoveryKeyCard.Paired(lines);

        Assert.Equal(lines, paired.Replace(' ', ' '));
        Assert.All(paired.Split('\n'), line =>
        {
            var halves = line.Split(' ');
            Assert.Equal(2, halves.Length);
            Assert.Equal(halves[0].Length, halves[1].Length);
        });
        Assert.Equal(4, paired.Split('\n').Length);
    }
}
