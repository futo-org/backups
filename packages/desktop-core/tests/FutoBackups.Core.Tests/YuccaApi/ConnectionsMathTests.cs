using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests.YuccaApi;

public class ConnectionsMathTests
{
    [Theory]
    [InlineData("16", 4, 16)]
    [InlineData("cores", 4, 4)]
    [InlineData("cores * 2", 4, 8)]
    [InlineData("min(16, cores * 2)", 4, 8)]
    [InlineData("min(16, cores * 2)", 32, 16)]
    [InlineData("max(2, cores / 2)", 1, 2)]
    [InlineData("(cores + 2) * 2 - 1", 3, 9)]
    [InlineData("min(max(1, cores), 8)", 64, 8)]
    [InlineData("  max( 4 ,cores )\t", 2, 4)]
    [InlineData("10 - 2 - 3", 1, 5)]
    [InlineData("24 / 2 / 3", 1, 4)]
    [InlineData("2 + 3 * 4", 1, 14)]
    [InlineData("min(1 / 0, 6)", 1, 6)]
    public void AnExpressionEvaluatesLikeTheServers(string expression, int cores, int expected)
    {
        Assert.True(ConnectionsMath.TryEvaluate(expression, cores, out var connections));
        Assert.Equal(expected, connections);
    }

    [Theory]
    [InlineData("cores / 3", 8, 2)]
    [InlineData("cores * 3 / 4", 3, 2)]
    [InlineData("cores / 4", 6, 1)]
    public void AFractionRoundsDown(string expression, int cores, int expected)
    {
        Assert.True(ConnectionsMath.TryEvaluate(expression, cores, out var connections));
        Assert.Equal(expected, connections);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("cores - 8")]
    [InlineData("cores / 16")]
    public void AResultBelowOneIsOneConnection(string expression)
    {
        Assert.True(ConnectionsMath.TryEvaluate(expression, 4, out var connections));
        Assert.Equal(1, connections);
    }

    [Fact]
    public void AnEnormousResultIsCappedRatherThanOverflowing()
    {
        Assert.True(ConnectionsMath.TryEvaluate("99999999999 * cores", 4, out var connections));
        Assert.Equal(int.MaxValue, connections);
    }

    [Theory]
    [InlineData("")]
    [InlineData("foo")]
    [InlineData("min(1)")]
    [InlineData("min(1, 2")]
    [InlineData("1 +")]
    [InlineData("2 ** 3")]
    [InlineData("cores cores")]
    [InlineData("1; process.exit(1)")]
    [InlineData("Cores")]
    [InlineData("-4")]
    [InlineData("1.5")]
    [InlineData("min 1, 2")]
    [InlineData("()")]
    [InlineData("1 / 0")]
    [InlineData("0 / 0")]
    [InlineData("4)")]
    [InlineData("4\u0085")]
    public void AnExpressionTheServerWouldRejectDoesNotEvaluate(string expression) =>
        Assert.False(ConnectionsMath.TryEvaluate(expression, 4, out _));

    [Fact]
    public void WhitespaceIsWhatTheServersJavaScriptCountsAsWhitespace()
    {
        Assert.True(ConnectionsMath.TryEvaluate("﻿16 　", 4, out var connections));
        Assert.Equal(16, connections);
    }

    [Fact]
    public void NestingTooDeepForTheStackDoesNotEvaluate()
    {
        var expression = new string('(', 1_000_000) + "4" + new string(')', 1_000_000);

        Assert.False(ConnectionsMath.TryEvaluate(expression, 4, out _));
    }
}
