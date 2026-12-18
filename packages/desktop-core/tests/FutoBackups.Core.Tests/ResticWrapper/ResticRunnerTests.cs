using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.ResticWrapper;

public sealed class ResticRunnerTests
{
    private static readonly ResticRunner Shell = OperatingSystem.IsWindows()
        ? new(Path.Combine(Environment.SystemDirectory, "cmd.exe"), DesktopPlatform.Windows.ResticVariables)
        : new("/bin/sh", DesktopPlatform.Linux.ResticVariables);

    private static ResticInvocation Command(string windows, string unix, IReadOnlyDictionary<string, string>? environment = null) =>
        new(OperatingSystem.IsWindows() ? ["/d", "/c", windows] : ["-c", unix], environment ?? new Dictionary<string, string>());

    private static ResticInvocation StopsOnStdinClose(CancellationToken kill) =>
        Command("echo started& sort >nul& echo stopped& exit 130", "echo started; cat >/dev/null; echo stopped; exit 130") with { StopsOnStdinClose = true, Kill = kill };

    private static ResticInvocation IgnoresStdinClose(CancellationToken kill) =>
        Command("echo started & ping -n 120 127.0.0.1 > nul", "echo started; sleep 120") with { StopsOnStdinClose = true, Kill = kill };

    [Fact]
    public async Task OnlyAllowedVariablesAndTheInvocationsOwnReachTheProcess()
    {
        Environment.SetEnvironmentVariable("FUTO_TEST_LEAK", "leaked");
        try
        {
            var result = await Shell.RunAsync(Command("set", "env", new Dictionary<string, string> { ["RESTIC_PASSWORD"] = "secret" }), cancellation: TestContext.Current.CancellationToken);

            Assert.Contains("RESTIC_PASSWORD=secret", result.Stdout, StringComparison.Ordinal);
            Assert.Contains(OperatingSystem.IsWindows() ? "SystemRoot=" : "PATH=", result.Stdout, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("FUTO_TEST_LEAK", result.Stdout, StringComparison.Ordinal);
        }
        finally
        {
            Environment.SetEnvironmentVariable("FUTO_TEST_LEAK", null);
        }
    }

    [Fact]
    public async Task AFailingExitCodeIsReturnedWithStderrRatherThanThrown()
    {
        var result = await Shell.RunAsync(Command("echo broken 1>&2 & exit 3", "echo broken 1>&2; exit 3"), cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(3, result.ExitCode);
        Assert.Contains("broken", result.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DiscardedOutputStillStreamsEveryLine()
    {
        var lines = new List<string>();

        var result = await Shell.RunAsync(Command("echo one& echo two", "echo one; echo two") with { RetainsStdout = false }, lines.Add, TestContext.Current.CancellationToken);

        Assert.Empty(result.Stdout);
        Assert.Equal(["one", "two"], lines);
    }

    [Fact(Timeout = 30_000)]
    public async Task CancellingARunningCommandStopsItBeforeItWouldFinish()
    {
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

        var run = Shell.RunAsync(Command("echo started & ping -n 120 127.0.0.1 > nul", "echo started; sleep 120"), line => cancellation.Cancel(), cancellation.Token);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
    }

    [Fact(Timeout = 30_000)]
    public async Task ACommandThatExitedBeforeTheCancellationKeepsItsResult()
    {
        using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

        var result = await Shell.RunAsync(
            Command("start /b cmd /d /c ping -n 2 127.0.0.1 ^>nul ^& echo late", "(sleep 1; echo late) & exit 0"),
            line => cancellation.Cancel(),
            cancellation.Token);

        Assert.True(cancellation.IsCancellationRequested);
        Assert.Equal(0, result.ExitCode);
        Assert.Contains("late", result.Stdout, StringComparison.Ordinal);
    }

    [Fact(Timeout = 30_000)]
    public async Task ClosingStdinLetsAStoppableCommandEndOnItsOwn()
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        using var kill = new CancellationTokenSource();
        var lines = new List<string>();

        var result = await Shell.RunAsync(StopsOnStdinClose(kill.Token), line =>
        {
            lines.Add(line);
            if (line == "started") stop.Cancel();
        }, stop.Token);

        Assert.Equal(130, result.ExitCode);
        Assert.Equal(["started", "stopped"], lines);
        Assert.False(kill.IsCancellationRequested);
    }

    [Fact(Timeout = 30_000)]
    public async Task AStoppableCommandKeepsItsStdinOpenUntilTheStop()
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        using var kill = new CancellationTokenSource();
        var waiting = new System.Diagnostics.Stopwatch();

        var result = await Shell.RunAsync(StopsOnStdinClose(kill.Token), line =>
        {
            if (line == "started")
            {
                waiting.Start();
                stop.CancelAfter(TimeSpan.FromMilliseconds(500));
            }
            else if (line == "stopped")
            {
                waiting.Stop();
            }
        }, stop.Token);

        Assert.Equal(130, result.ExitCode);
        Assert.True(waiting.Elapsed >= TimeSpan.FromMilliseconds(400), $"stdin closed {waiting.Elapsed} after the command started");
    }

    [Fact(Timeout = 30_000)]
    public async Task AStoppableCommandThatIgnoresTheClosedStdinIsKilledWhenTheKillTokenFires()
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        using var kill = new CancellationTokenSource();

        var run = Shell.RunAsync(IgnoresStdinClose(kill.Token), line =>
        {
            stop.Cancel();
            kill.CancelAfter(TimeSpan.FromMilliseconds(200));
        }, stop.Token);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
        Assert.True(kill.IsCancellationRequested);
    }

    [Fact(Timeout = 30_000)]
    public async Task AStoppableCommandWithoutAKillTokenIsKilledAtOnce()
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

        var run = Shell.RunAsync(IgnoresStdinClose(CancellationToken.None), line => stop.Cancel(), stop.Token);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
    }

    [Fact(Timeout = 30_000)]
    public async Task AKillWithoutAStopStillKills()
    {
        using var kill = new CancellationTokenSource();

        var run = Shell.RunAsync(IgnoresStdinClose(kill.Token), line => kill.Cancel(), TestContext.Current.CancellationToken);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
    }

    [Fact(Timeout = 30_000)]
    public async Task ACallbackThatThrowsStopsTheCommandAndSurfacesTheError()
    {
        var run = Shell.RunAsync(
            Command("for /l %i in (1,1,1000000) do @echo line %i", "i=0; while [ $i -lt 1000000 ]; do echo line $i; i=$((i+1)); done"),
            line => throw new InvalidOperationException("callback failed"),
            TestContext.Current.CancellationToken);

        var error = await Assert.ThrowsAsync<InvalidOperationException>(() => run);

        Assert.Equal("callback failed", error.Message);
    }

    [Fact]
    public async Task ACommandCancelledBeforeItStartsNeverRuns()
    {
        var marker = Path.Combine(Path.GetTempPath(), $"futo-runner-{Guid.NewGuid():N}");
        using var cancellation = new CancellationTokenSource();
        await cancellation.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Shell.RunAsync(Command($"type nul > \"{marker}\"", $"touch '{marker}'"), cancellation: cancellation.Token));
        Assert.False(File.Exists(marker));
    }
}
