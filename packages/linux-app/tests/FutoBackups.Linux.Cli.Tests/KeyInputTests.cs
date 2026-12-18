using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Output;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class KeyInputTests
{
    private const string Key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    [Theory]
    [InlineData("\n")]
    [InlineData("\r")]
    [InlineData("\r\n")]
    public void ReadsAllFourDisplayedLinesAndLeavesTheNextResponseAlone(string separator)
    {
        var keys = Keys(string.Join(separator, RepositoryKeys.DisplayLines(Key)) + "\rnext\r");
        var entered = KeyInput.ReadHidden(keys.Dequeue, TestContext.Current.CancellationToken);
        Assert.Equal(Key, RepositoryKeys.NormalizedMasterKey(Assert.IsType<string>(entered)));
        Assert.Equal("next", KeyInput.ReadHidden(keys.Dequeue, TestContext.Current.CancellationToken));
    }

    [Fact]
    public void AcceptsOneLineAndBackspaceWithoutConsumingAnotherResponse()
    {
        var keys = Keys("error\rX\b" + Key + "\r");
        Assert.Equal("error", KeyInput.ReadHidden(keys.Dequeue, TestContext.Current.CancellationToken));
        Assert.Equal(Key, KeyInput.ReadHidden(keys.Dequeue, TestContext.Current.CancellationToken));
    }

    [Fact]
    public void EndOfInputOrCancellationAbandonsAnIncompleteKey()
    {
        var keys = Keys(RepositoryKeys.DisplayLines(Key)[0] + "\r\u0004");
        Assert.Null(KeyInput.ReadHidden(keys.Dequeue, TestContext.Current.CancellationToken));
        using var stop = new CancellationTokenSource();
        keys = Keys(Key + "\r");
        Assert.ThrowsAny<OperationCanceledException>(() => KeyInput.ReadHidden(() =>
        {
            stop.Cancel();
            return keys.Dequeue();
        }, stop.Token));
    }

    [Fact]
    public void DoesNotAcceptAValidPrefixOfAnOversizedResponse()
    {
        var keys = Keys(Key.PadRight(KeyInput.Limit) + "A\r");
        var entered = KeyInput.ReadHidden(keys.Dequeue, TestContext.Current.CancellationToken);
        Assert.Null(RepositoryKeys.NormalizedMasterKey(Assert.IsType<string>(entered)));
        Assert.Empty(keys);
    }

    private static Queue<ConsoleKeyInfo> Keys(string input) => new(input.Select(value => new ConsoleKeyInfo(value, value switch
    {
        '\n' or '\r' => ConsoleKey.Enter,
        '\b' => ConsoleKey.Backspace,
        _ => ConsoleKey.A,
    }, false, false, false)));
}
