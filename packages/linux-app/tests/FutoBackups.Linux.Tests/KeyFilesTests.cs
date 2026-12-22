using System.Text;

using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Tests;

public sealed class KeyFilesTests : IDisposable
{
    private const UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    private const string Key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    private readonly string directory = Directory.CreateTempSubdirectory("futo-key-files-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public async Task SavingTheKeyWritesTheWindowsFileTextReadableOnlyByTheOwner()
    {
        var path = Path.Combine(directory, "FUTO Backups Recovery Key.txt");
        var card = new RecoveryKeyCardViewModel(new NoClipboard(), new SavesTo(path), new LinuxKeyFiles(), new NoPrinter()) { Key = Key };

        await card.SaveCommand.ExecuteAsync(null);

        var windowsFileText = Text.KeyFileTitle + "\n\n" + string.Join(" ", RepositoryKeys.DisplayLines(Key)) + "\n\n" + Text.KeyKeepItSafe + "\n";
        Assert.True(card.IsSaved);
        Assert.Equal(Encoding.UTF8.GetBytes(windowsFileText), await File.ReadAllBytesAsync(path, TestContext.Current.CancellationToken));
        Assert.Equal(OwnerOnly, File.GetUnixFileMode(path));
    }

    [Fact]
    public async Task AnExistingFileIsReplacedByANewOwnerOnlyFileInsteadOfChangedInPlace()
    {
        var path = Path.Combine(directory, "key.txt");
        var earlier = Path.Combine(directory, "earlier.txt");
        await File.WriteAllTextAsync(path, "old", TestContext.Current.CancellationToken);
        File.SetUnixFileMode(path, OwnerOnly | UnixFileMode.GroupRead | UnixFileMode.OtherRead);
        using (var link = System.Diagnostics.Process.Start("ln", [path, earlier]))
        {
            await link.WaitForExitAsync(TestContext.Current.CancellationToken);
            Assert.Equal(0, link.ExitCode);
        }

        await new LinuxKeyFiles().WriteSecretAsync(path, "new");

        Assert.Equal("new", await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken));
        Assert.Equal(OwnerOnly, File.GetUnixFileMode(path));
        Assert.Equal("old", await File.ReadAllTextAsync(earlier, TestContext.Current.CancellationToken));
        Assert.Equal(OwnerOnly | UnixFileMode.GroupRead | UnixFileMode.OtherRead, File.GetUnixFileMode(earlier));
        Assert.Equal(["earlier.txt", "key.txt"], Directory.GetFiles(directory).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task AFailedWriteLeavesNoFileBehind()
    {
        var missing = Path.Combine(directory, "missing", "key.txt");

        await Assert.ThrowsAnyAsync<IOException>(() => new LinuxKeyFiles().WriteSecretAsync(missing, Key));

        Assert.Empty(Directory.GetFileSystemEntries(directory));
    }

    [Fact]
    public async Task AWriteThatFailsAfterTheKeyIsWrittenLeavesNoTemporaryFileBehind()
    {
        var taken = Directory.CreateDirectory(Path.Combine(directory, "key.txt")).FullName;

        await Assert.ThrowsAnyAsync<IOException>(() => new LinuxKeyFiles().WriteSecretAsync(taken, Key));

        Assert.Equal([taken], Directory.GetFileSystemEntries(directory));
    }

    private sealed class SavesTo(string path) : IPickers
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<string?>(null);

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<IReadOnlyList<string>>([]);

        public Task<string?> PickFileAsync() => Task.FromResult<string?>(null);

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Task.FromResult<string?>(path);
    }

    private sealed class NoClipboard : IClipboard
    {
        public bool Copy(string text) => false;

        public Task<bool> CopyImageAsync(byte[] png) => Task.FromResult(false);

        public bool CopySecret(string text) => false;
    }

    private sealed class NoPrinter : IKeyPrinter
    {
        public Task<bool> PrintAsync(string title, IReadOnlyList<string> lines, string footer) => Task.FromResult(false);
    }
}
