using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class EngineCompositionTests : IDisposable
{
    private readonly string home = Directory.CreateTempSubdirectory("futo-composition-").FullName;

    private string Cache => Path.Combine(home, ".cache", "futo-backups");

    public void Dispose()
    {
        if (Directory.Exists(Cache))
        {
            File.SetUnixFileMode(Cache, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        Directory.Delete(home, true);
    }

    [Fact]
    public void ACacheFolderInsideAFolderThatIsNotTheUsersIsAStartupFailureThatNamesIt()
    {
        Assert.SkipWhen(Environment.UserName == "root", "root can create a folder in a read-only one");
        Directory.CreateDirectory(Cache);
        File.SetUnixFileMode(Cache, UnixFileMode.UserRead | UnixFileMode.UserExecute);

        var failure = EngineComposition.CacheFailure(Path.Combine(Cache, "restic"), home);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorCacheFolderUnusable, "~/.cache/futo-backups/restic"), failure);
    }

    [Fact]
    public void AFileWhereTheCacheFolderGoesIsAStartupFailure()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Cache)!);
        File.WriteAllText(Cache, string.Empty);

        Assert.Equal(string.Format(CultureInfo.CurrentCulture, Text.ErrorCacheFolderUnusable, "~/.cache/futo-backups/restic"), EngineComposition.CacheFailure(Path.Combine(Cache, "restic"), home));
    }

    [Fact]
    public void AMissingCacheFolderIsCreated()
    {
        var restic = Path.Combine(Cache, "restic");

        Assert.Null(EngineComposition.CacheFailure(restic, home));
        Assert.True(Directory.Exists(restic));
    }
}
