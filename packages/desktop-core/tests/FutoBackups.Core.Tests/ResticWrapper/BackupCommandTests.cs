using System.Security.Cryptography;
using System.Text.Json;

using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.ResticWrapper;

public sealed class BackupCommandTests : ResticRepository
{
    [Fact]
    public async Task ABackupReportsProgressAndASummaryOfWhatItAdded()
    {
        await InitAsync();
        var folder = Folder(("a.txt", "one"), ("photos/b.jpg", "two"));
        await File.WriteAllBytesAsync(Path.Combine(folder, "photos", "b.jpg"), RandomNumberGenerator.GetBytes(32 * 1024 * 1024), TestContext.Current.CancellationToken);
        var messages = new List<ResticMessage>();

        var result = await RunAsync(In(ResticCli.Backup()).Host("test-pc").ProgressFps(60).DiscardStdout().AddFile(folder), line => messages.Add(ResticOutput.ParseLine(line)));

        Assert.Equal(ResticExitCode.Success, result.ExitCode);
        Assert.Empty(result.Stdout);
        Assert.Contains(messages, message => message is ResticMessage.Status);
        var summary = Assert.Single(messages.OfType<ResticMessage.Summary>()).Value;
        Assert.Equal(2, summary.FilesNew);
        Assert.NotNull(summary.SnapshotId);
    }

    [Fact]
    public async Task ExcludedPathsAreLeftOutIgnoringCase()
    {
        await InitAsync();
        var folder = Folder(("keep.txt", "keep"), ("node_modules/lib.js", "skip"), ("Cache/blob", "skip"));

        var target = Path.Combine(Root, "restored");

        var result = await RunAsync(In(ResticCli.Backup()).IExclude(Path.Combine("**", "NODE_MODULES"), Path.Combine(folder, "cache")).AddFile(folder));
        await RunAsync(In(ResticCli.Restore()).Target(target).Snapshot("latest"));

        Assert.Equal(ResticExitCode.Success, result.ExitCode);
        Assert.Equal(["keep.txt"], Directory.EnumerateFiles(target, "*", SearchOption.AllDirectories).Select(Path.GetFileName));
    }

    [Fact]
    public async Task ExcludedPathsAreLeftOutMatchingCase()
    {
        await InitAsync();
        var folder = Folder(("keep.txt", "keep"), ("node_modules/lib.js", "skip"), ("Cache/blob", "kept"));

        var target = Path.Combine(Root, "restored");

        var result = await RunAsync(In(ResticCli.Backup()).Exclude(Path.Combine("**", "node_modules"), Path.Combine(folder, OperatingSystem.IsWindows() ? "Cache" : "cache")).AddFile(folder));
        await RunAsync(In(ResticCli.Restore()).Target(target).Snapshot("latest"));

        Assert.Equal(ResticExitCode.Success, result.ExitCode);
        Assert.Equal(OperatingSystem.IsWindows() ? ["keep.txt"] : ["blob", "keep.txt"], Directory.EnumerateFiles(target, "*", SearchOption.AllDirectories).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task TheHostAndTagsAreRecordedOnTheSnapshot()
    {
        await InitAsync();

        var snapshot = await BackUpAsync(Folder(("a.txt", "one")), "office-pc", "scheduled", "windows");

        Assert.Equal("office-pc", snapshot.Hostname);
        Assert.Equal(["scheduled", "windows"], snapshot.Tags);
    }

    [Fact]
    public async Task AFileThatCannotBeReadEndsWithTheIncompleteSnapshotCode()
    {
        await InitAsync();
        var folder = Folder(("open.db", "locked"), ("fine.txt", "fine"));
        await using var held = Unreadable(Path.Combine(folder, "open.db"));

        var result = await RunAsync(In(ResticCli.Backup()).AddFile(folder));

        Assert.Equal(ResticExitCode.CouldNotReadSource, result.ExitCode);
        Assert.Contains("open.db", ResticOutput.LastItemError(result.Stderr), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task BackingUpToARepositoryThatDoesNotExistEndsWithItsCode()
    {
        var result = await RunAsync(In(ResticCli.Backup()).AddFile(Folder(("a.txt", "one"))));

        Assert.Equal(ResticExitCode.RepositoryDoesNotExist, result.ExitCode);
    }

    [Fact]
    public async Task AWrongPasswordEndsWithItsCodeAndResticsMessage()
    {
        await InitAsync();

        var result = await RunAsync(In(ResticCli.Backup(), "wrong").AddFile(Folder(("a.txt", "one"))));

        Assert.Equal(ResticExitCode.WrongPassword, result.ExitCode);
        Assert.Contains("password", ResticOutput.LastError(result.Stderr), StringComparison.OrdinalIgnoreCase);
    }

    [Fact(Timeout = 120_000)]
    public async Task ABackupStoppedByClosingItsStdinReleasesItsLockAndTheNextOneResumesFromWhatItUploaded()
    {
        var restic = ResticVersion.Parse(ResticOutput.ParseVersion((await RunAsync(ResticCli.Version())).Stdout));
        Assert.SkipUnless(restic.StopsGracefully, $"restic {restic.Text} cannot stop gracefully.");
        await InitAsync();
        var folder = Folder(("a.txt", "one"));
        for (var index = 0; index < 32; index++)
        {
            await File.WriteAllBytesAsync(Path.Combine(folder, $"{index:D2}.bin"), RandomNumberGenerator.GetBytes(4 * 1024 * 1024), TestContext.Current.CancellationToken);
        }

        using var stop = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        using var kill = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var backup = In(ResticCli.Backup()).GracefulStop().StopOnStdinClose().ReadConcurrency(1).PackSize(4).ProgressFps(60).AddFile(folder).ToInvocation() with { Kill = kill.Token };

        var stopped = await Runner.RunAsync(backup, line =>
        {
            if (ResticOutput.ParseLine(line) is ResticMessage.Status { Progress.FilesDone: > 0 }) stop.Cancel();
        }, stop.Token);
        var locks = await RunAsync(In(new SimpleCommand("list", "locks")));
        string? summary = null;
        var resumed = await RunAsync(In(ResticCli.Backup()).AddFile(folder), line =>
        {
            if (ResticOutput.ParseLine(line) is ResticMessage.Summary) summary = line;
        });

        Assert.Equal(ResticExitCode.Interrupted, stopped.ExitCode);
        Assert.Contains("backup stopped before completion", stopped.Stderr, StringComparison.Ordinal);
        Assert.False(kill.IsCancellationRequested);
        Assert.Equal(ResticExitCode.Success, locks.ExitCode);
        Assert.Empty(locks.Stdout.Trim());
        Assert.Equal(ResticExitCode.Success, resumed.ExitCode);
        using var json = JsonDocument.Parse(summary!);
        Assert.True(json.RootElement.GetProperty("files_resumed").GetInt32() > 0, summary);
    }

    private static FileStream? Unreadable(string path)
    {
        if (OperatingSystem.IsWindows()) return new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        File.SetUnixFileMode(path, UnixFileMode.None);
        Assert.SkipWhen(CanRead(path), "A superuser reads every file, so nothing is unreadable.");
        return null;
    }

    private static bool CanRead(string path)
    {
        try
        {
            File.OpenRead(path).Dispose();
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }
}
