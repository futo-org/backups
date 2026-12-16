using System.Diagnostics;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class InstanceLockTests : IDisposable
{
    private const int Conflict = 3;

    private readonly string root = Directory.CreateTempSubdirectory("futo-instance-").FullName;

    private string Folder => Path.Combine(root, "futo-backups");

    private string LockFile => Path.Combine(Folder, InstanceLock.FileName);

    public void Dispose() => Directory.Delete(root, true);

    [Fact]
    public void ASecondLockOnTheSameFolderIsRefusedUntilTheFirstIsReleased()
    {
        using (var first = InstanceLock.TryAcquire(Folder))
        {
            Assert.NotNull(first);
            Assert.Null(InstanceLock.TryAcquire(Folder));
        }

        using var again = InstanceLock.TryAcquire(Folder);
        Assert.NotNull(again);
    }

    [Fact]
    public async Task AnotherProcessCannotTakeTheLockWhileThisOneHoldsIt()
    {
        using (var held = InstanceLock.TryAcquire(Folder))
        {
            Assert.NotNull(held);
            Assert.Equal(Conflict, await LockFromAnotherProcessAsync());
        }

        Assert.Equal(0, await LockFromAnotherProcessAsync());
    }

    [Fact]
    public async Task TheLockIsRefusedWhileAnotherProcessHoldsIt()
    {
        Directory.CreateDirectory(Folder);
        var start = new ProcessStartInfo("flock", ["--close", LockFile, "sh", "-c", "echo held && exec sleep 30"]) { RedirectStandardOutput = true };
        using (var holder = Process.Start(start)!)
        {
            try
            {
                Assert.Equal("held", await holder.StandardOutput.ReadLineAsync(TestContext.Current.CancellationToken));
                Assert.Null(InstanceLock.TryAcquire(Folder));
            }
            finally
            {
                holder.Kill(entireProcessTree: true);
                await holder.WaitForExitAsync(TestContext.Current.CancellationToken);
            }
        }

        using var after = InstanceLock.TryAcquire(Folder);
        Assert.NotNull(after);
    }

    [Fact]
    public async Task AProgramStartedWhileTheLockIsHeldDoesNotKeepItAfterwards()
    {
        var held = InstanceLock.TryAcquire(Folder);
        Assert.NotNull(held);
        using var child = Process.Start("sleep", "30");
        try
        {
            held.Dispose();

            Assert.Equal(0, await LockFromAnotherProcessAsync());
        }
        finally
        {
            child.Kill();
            await child.WaitForExitAsync(TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public void OnlyTheOwnerCanOpenTheLockFile()
    {
        Directory.CreateDirectory(Folder);
        File.WriteAllText(LockFile, string.Empty);
        File.SetUnixFileMode(LockFile, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);

        using var held = InstanceLock.TryAcquire(Folder);

        Assert.NotNull(held);
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(LockFile));
    }

    [Fact]
    public void ALinkInPlaceOfTheLockFileIsAnErrorAndLeavesItsTargetAlone()
    {
        Directory.CreateDirectory(Folder);
        var target = Path.Combine(root, "script.sh");
        File.WriteAllText(target, string.Empty);
        var mode = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute | UnixFileMode.GroupRead | UnixFileMode.OtherRead;
        File.SetUnixFileMode(target, mode);
        File.CreateSymbolicLink(LockFile, target);

        Assert.ThrowsAny<IOException>(() => InstanceLock.TryAcquire(Folder));
        Assert.Equal(mode, File.GetUnixFileMode(target));
    }

    [Fact]
    public void ALockFileThatCannotBeOpenedIsAnError()
    {
        Directory.CreateDirectory(Path.Combine(Folder, InstanceLock.FileName));

        Assert.ThrowsAny<IOException>(() => InstanceLock.TryAcquire(Folder));
    }

    private async Task<int> LockFromAnotherProcessAsync()
    {
        using var locking = Process.Start("flock", ["--nonblock", "--conflict-exit-code", Conflict.ToString(System.Globalization.CultureInfo.InvariantCulture), LockFile, "true"]);
        await locking.WaitForExitAsync(TestContext.Current.CancellationToken);
        return locking.ExitCode;
    }
}
