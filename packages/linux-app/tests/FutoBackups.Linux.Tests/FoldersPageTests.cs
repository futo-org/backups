using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class FoldersPageTests : IAsyncDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-folders-page-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");

    public FoldersPageTests()
    {
        Environment.SetEnvironmentVariable("TMPDIR", directory);
    }

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    [Fact]
    public void ADropKeepsEachLocalPathOutsideThePortalOnce()
    {
        var folder = Directory.CreateDirectory(Path.Combine(directory, "Projects")).FullName;
        var file = Path.Combine(directory, "notes.txt");
        var missing = Path.Combine(directory, "missing");
        var runtime = Directory.CreateDirectory(Path.Combine(directory, "run")).FullName;
        var portal = Directory.CreateDirectory(Path.Combine(runtime, "doc", "1a2b3c", "Shared")).FullName;

        var candidates = FolderDrops.Candidates(
            [
                Gio.FileHelper.NewForPath(folder),
                Gio.FileHelper.NewForPath(file),
                Gio.FileHelper.NewForPath(missing),
                Gio.FileHelper.NewForPath(portal),
                Gio.FileHelper.NewForUri("nope://example.invalid/Shared"),
                Gio.FileHelper.NewForPath(folder),
            ],
            runtime);

        Assert.Equal([folder, file, missing], candidates);
    }

    [Fact]
    public void ADroppedLinkIsBackedUpAsTheFolderItPointsTo()
    {
        var folder = Directory.CreateDirectory(Path.Combine(directory, "Projects")).FullName;
        var other = Directory.CreateDirectory(Path.Combine(directory, "Photos")).FullName;
        var file = Path.Combine(directory, "notes.txt");
        File.WriteAllText(file, "notes");
        var linked = Path.Combine(directory, "Linked");
        Directory.CreateSymbolicLink(linked, other);
        var dangling = Path.Combine(directory, "Dangling");
        Directory.CreateSymbolicLink(dangling, Path.Combine(directory, "gone"));

        var folders = NativePath.Folders([folder, file, Path.Combine(directory, "missing"), dangling, linked], null);

        Assert.Equal([folder, other], folders);
    }

    [Fact]
    public void ALinkDroppedWithTheFolderItPointsToAddsThatFolderOnce()
    {
        var other = Directory.CreateDirectory(Path.Combine(directory, "Photos")).FullName;
        var linked = Path.Combine(directory, "Linked");
        Directory.CreateSymbolicLink(linked, other);

        Assert.Equal([other], NativePath.Folders([linked, other], null));
    }

    [Fact]
    public void ALinkIntoThePortalAddsNothing()
    {
        var runtime = Directory.CreateDirectory(Path.Combine(directory, "run")).FullName;
        var portal = Directory.CreateDirectory(Path.Combine(runtime, "doc", "1a2b3c", "Shared")).FullName;
        var linked = Path.Combine(directory, "Shared");
        Directory.CreateSymbolicLink(linked, portal);

        Assert.Empty(NativePath.Folders([linked], runtime));
    }

    [Fact]
    public void AFolderReachedThroughALinkIntoThePortalAddsNothing()
    {
        var runtime = Directory.CreateDirectory(Path.Combine(directory, "run")).FullName;
        Directory.CreateDirectory(Path.Combine(runtime, "doc", "1a2b3c", "Shared"));
        var exports = Path.Combine(directory, "exports");
        Directory.CreateSymbolicLink(exports, Path.Combine(runtime, "doc"));

        Assert.Empty(NativePath.Folders([Path.Combine(exports, "1a2b3c", "Shared")], runtime));
    }

    [Fact]
    public void AChainOfLinksIsFollowedToTheFolderAtItsEnd()
    {
        var folder = Directory.CreateDirectory(Path.Combine(directory, "Projects")).FullName;
        var second = Path.Combine(directory, "Second");
        Directory.CreateSymbolicLink(second, folder);
        var first = Path.Combine(directory, "First");
        Directory.CreateSymbolicLink(first, "Second");

        Assert.Equal([folder], NativePath.Folders([first], null));
    }

    [Fact]
    public void ALinkWhoseTargetEndsInASlashIsStillFollowedToTheFolderAtTheEndOfTheChain()
    {
        var folder = Directory.CreateDirectory(Path.Combine(directory, "Projects")).FullName;
        var second = Path.Combine(directory, "Second");
        Directory.CreateSymbolicLink(second, folder + "/");
        var first = Path.Combine(directory, "First");
        Directory.CreateSymbolicLink(first, "Second/");

        Assert.Equal([folder], NativePath.Folders([first + "/", folder + "/"], null));
    }

    [Fact]
    public void ALinkWhoseTargetClimbsOutOfALinkedFolderIsFollowedTheWayTheKernelDoes()
    {
        var disk = Directory.CreateDirectory(Path.Combine(directory, "srv", "disk")).FullName;
        Directory.CreateDirectory(Path.Combine(directory, "srv", "Photos"));
        var data = Directory.CreateDirectory(Path.Combine(directory, "data")).FullName;
        Directory.CreateDirectory(Path.Combine(data, "Photos"));
        Directory.CreateSymbolicLink(Path.Combine(data, "mount"), disk);
        var shortcut = Path.Combine(data, "shortcut");
        Directory.CreateSymbolicLink(shortcut, "mount/../Photos");

        var folder = Assert.Single(NativePath.Folders([shortcut], null));

        Assert.EndsWith("/srv/Photos", folder, StringComparison.Ordinal);
    }

    [Fact]
    public void ALinkEarlierInThePathIsLeftAsItIs()
    {
        Directory.CreateDirectory(Path.Combine(directory, "real", "Projects"));
        var home = Path.Combine(directory, "home");
        Directory.CreateSymbolicLink(home, Path.Combine(directory, "real"));
        var projects = Path.Combine(home, "Projects");

        Assert.Equal([projects], NativePath.Folders([projects], null));
    }

    [Fact]
    public void AnExclusionPickedThroughALinkIsSpelledFromTheFolderBackedUp()
    {
        var photos = Directory.CreateDirectory(Path.Combine(directory, "mnt", "photos", "Private")).Parent!.FullName;
        File.WriteAllText(Path.Combine(photos, "Private", "id.jpg"), "id");
        var home = Directory.CreateDirectory(Path.Combine(directory, "home")).FullName;
        Directory.CreateSymbolicLink(Path.Combine(home, "Photos"), photos);
        string[] folders = [home, photos];

        Assert.Equal([Path.Combine(photos, "Private")], NativePath.InFolders(Path.Combine(home, "Photos", "Private"), folders));
        Assert.Equal([Path.Combine(photos, "Private", "id.jpg")], NativePath.InFolders(Path.Combine(home, "Photos", "Private", "id.jpg"), folders));
        Assert.Equal([Path.Combine(home, "Photos")], NativePath.InFolders(Path.Combine(home, "Photos"), folders));
    }

    [Fact]
    public void AnExclusionReachedThroughTheRealLocationIsSpelledAsTheFolderIs()
    {
        Directory.CreateDirectory(Path.Combine(directory, "var", "home", "Projects", "build"));
        var home = Path.Combine(directory, "home");
        Directory.CreateSymbolicLink(home, Path.Combine(directory, "var", "home"));
        var projects = Path.Combine(home, "Projects");
        string[] folders = [projects];

        Assert.Equal([Path.Combine(projects, "build")], NativePath.InFolders(Path.Combine(projects, "build"), folders));
        Assert.Equal([Path.Combine(projects, "build")], NativePath.InFolders(Path.Combine(directory, "var", "home", "Projects", "build"), folders));
        Assert.Equal([projects], NativePath.InFolders(Path.Combine(directory, "var", "home", "Projects"), folders));
    }

    [Fact]
    public void AnExclusionIsSpelledFromEveryFolderThatReachesIt()
    {
        var projects = Directory.CreateDirectory(Path.Combine(directory, "data", "Projects")).FullName;
        File.WriteAllText(Path.Combine(projects, "private.txt"), "private");
        var shortcut = Path.Combine(directory, "shortcut");
        Directory.CreateSymbolicLink(shortcut, Path.Combine(directory, "data"));
        var data = Path.Combine(directory, "data");
        string[] folders = [data, Path.Combine(shortcut, "Projects"), projects];

        Assert.Equal(
            [Path.Combine(data, "Projects", "private.txt"), Path.Combine(shortcut, "Projects", "private.txt")],
            NativePath.InFolders(Path.Combine(projects, "private.txt"), folders));
    }

    [Fact]
    public void AnExclusionOutsideEveryFolderIsKeptAsPicked()
    {
        var elsewhere = Directory.CreateDirectory(Path.Combine(directory, "elsewhere", "old")).FullName;
        var projects = Directory.CreateDirectory(Path.Combine(directory, "Projects")).FullName;
        var gone = Path.Combine(directory, "gone", "file.txt");

        Assert.Equal([elsewhere], NativePath.InFolders(elsewhere, [projects]));
        Assert.Equal([gone], NativePath.InFolders(gone, [projects]));
        Assert.Equal([elsewhere], NativePath.InFolders(elsewhere, []));
    }

    [Fact]
    public void ADropOfOnlyFilesAddsNothing()
    {
        var file = Path.Combine(directory, "notes.txt");
        File.WriteAllText(file, "notes");

        Assert.Empty(NativePath.Folders(FolderDrops.Candidates([Gio.FileHelper.NewForPath(file)], null), null));
    }

    [Fact]
    public async Task AnInvalidPatternKeepsThePopoverOpenWithItsError()
    {
        using var folders = await FoldersAsync();
        var added = 0;
        folders.PatternAdded += () => added++;

        folders.PatternDraft = "   ";
        await folders.AddPatternCommand.ExecuteAsync(null);

        Assert.Equal(0, added);
        Assert.Equal(Text.ErrorEnterFolderFilePattern, folders.PatternError);
        Assert.True(folders.HasPatternError);
        Assert.False(folders.ShowsPatternHint);
        Assert.Empty(folders.Model.CustomExclusions);
    }

    [Fact]
    public async Task AValidPatternIsAddedAndClosesThePopover()
    {
        using var folders = await FoldersAsync();
        var added = 0;
        folders.PatternAdded += () => added++;

        folders.PatternDraft = "~/Downloads/Old";
        await folders.AddPatternCommand.ExecuteAsync(null);

        Assert.Equal(1, added);
        Assert.Null(folders.PatternError);
        Assert.Equal([Path.Combine(directory, "Downloads", "Old")], folders.Model.CustomExclusions);
        Assert.Equal("~/Downloads/Old", folders.Model.ExclusionLabel(folders.Model.CustomExclusions[0]));
    }

    [Fact]
    public async Task ARepeatedPatternIsRefusedAndEditingClearsTheError()
    {
        using var folders = await FoldersAsync();
        var added = 0;
        folders.PatternAdded += () => added++;
        folders.PatternDraft = "*.iso";
        await folders.AddPatternCommand.ExecuteAsync(null);

        folders.ResetPattern();
        folders.PatternDraft = "*.iso";
        await folders.AddPatternCommand.ExecuteAsync(null);

        Assert.Equal(1, added);
        Assert.Equal(Text.ErrorAlreadyExcluded, folders.PatternError);
        folders.PatternDraft = "*.img";
        Assert.Null(folders.PatternError);
        Assert.True(folders.ShowsPatternHint);
    }

    [Fact]
    public async Task OpeningThePopoverAgainStartsFromAnEmptyPattern()
    {
        using var folders = await FoldersAsync();
        folders.PatternDraft = "   ";
        await folders.AddPatternCommand.ExecuteAsync(null);
        Assert.NotNull(folders.PatternError);

        folders.ResetPattern();

        Assert.Equal(string.Empty, folders.PatternDraft);
        Assert.Null(folders.PatternError);
    }

    [Fact]
    public void FolderRowsFollowTheFolderOrderAndKeepTheRowThatHasFocus()
    {
        var list = new FakeRows();
        var rows = FolderRows(list);
        rows.Reconcile(Folders("/home/sam/Documents", "/home/sam/Pictures", "/home/sam/Music"));
        var music = rows.RowFor("/home/sam/Music")!;
        list.Focused = music;

        rows.Reconcile(Folders("/home/sam/Music", "/home/sam/Documents", "/home/sam/Pictures"));

        Assert.Equal(["/home/sam/Music", "/home/sam/Documents", "/home/sam/Pictures"], list.Paths);
        Assert.Same(music, rows.RowFor("/home/sam/Music"));
        Assert.Same(music, list.Focused);
        Assert.Equal(3, rows.Created);
    }

    [Fact]
    public void RemovingTheFocusedFolderFocusesTheNextOneThenTheAddFolderButton()
    {
        var list = new FakeRows();
        var rows = FolderRows(list);
        rows.Reconcile(Folders("/home/sam/Documents", "/home/sam/Pictures", "/home/sam/Music"));
        list.Focused = rows.RowFor("/home/sam/Pictures");

        rows.Reconcile(Folders("/home/sam/Documents", "/home/sam/Music"));
        Assert.Same(rows.RowFor("/home/sam/Music"), list.Focused);

        rows.Reconcile(Folders("/home/sam/Documents"));
        Assert.Same(rows.RowFor("/home/sam/Documents"), list.Focused);

        rows.Reconcile([]);
        Assert.True(list.FocusedAddFolder);
    }

    private static Reconciler<FolderItem, string, FakeRow> FolderRows(FakeRows list) =>
        new(list, folder => folder.Path, folder => new FakeRow(folder), (row, folder) => row.Folder = folder);

    private static List<FolderItem> Folders(params string[] paths) => [.. paths.Select(path => new FolderItem(path, PathStyle.Unix))];

    private async Task<FoldersViewModel> FoldersAsync()
    {
        var model = MockServices.Model(new StubPlatform(directory));
        models.Add(model);
        await model.StartAsync();
        var known = new LinuxKnownFolders(directory, UserDirectories.Parse(directory, string.Empty));
        var front = new FrontEnd();
        return new FoldersViewModel(model, known, front, front, front);
    }

    private sealed class FakeRow(FolderItem folder)
    {
        public FolderItem Folder { get; set; } = folder;
    }

    private sealed class FakeRows : IRowList<FakeRow>
    {
        private readonly List<FakeRow> rows = [];

        public IReadOnlyList<string> Paths => [.. rows.Select(row => row.Folder.Path)];

        public FakeRow? Focused { get; set; }

        public bool FocusedAddFolder { get; private set; }

        public int IndexOf(FakeRow row) => rows.IndexOf(row);

        public void Insert(FakeRow row, int index) => rows.Insert(Math.Min(index, rows.Count), row);

        public void Remove(FakeRow row)
        {
            rows.Remove(row);
            if (Focused == row)
            {
                Focused = null;
            }
        }

        public bool HasFocus(FakeRow row) => Focused == row;

        public void Focus(FakeRow? row)
        {
            Focused = row;
            FocusedAddFolder = row is null;
        }
    }

    private sealed class FrontEnd : IPickers, IDialogs, IFileReveal
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<string?>(null);

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<IReadOnlyList<string>>([]);

        public Task<string?> PickFileAsync() => Task.FromResult<string?>(null);

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Task.FromResult<string?>(null);

        public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal) => Task.FromResult(false);

        public Task ShowWarningsAsync(BackupWarnings warnings) => Task.CompletedTask;

        public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => Task.CompletedTask;

        public Task ShowExclusionsAsync() => Task.CompletedTask;

        public Task ShowChangeRecoveryKeyAsync() => Task.CompletedTask;

        public Task ShowLicencesAsync() => Task.CompletedTask;

        public Task ShowUnlinkAsync() => Task.CompletedTask;

        public Task ShowDeleteBackupAsync() => Task.CompletedTask;

        public Task ShowSpeedTestImageAsync(SpeedTestResult result) => Task.CompletedTask;

        public Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot) => Task.FromResult<IReadOnlyList<SnapshotEntry>?>(null);

        public Task OpenFolderAsync(string folder) => Task.CompletedTask;

        public Task RevealAsync(string path) => Task.CompletedTask;
    }
}
