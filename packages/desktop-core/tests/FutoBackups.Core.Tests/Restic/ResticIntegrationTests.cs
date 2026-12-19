using System.Globalization;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Restic;

public sealed class ResticIntegrationTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory("futo-restic-").FullName;
    private readonly ResticRunner runner;
    private readonly ResticContext context;

    public ResticIntegrationTests()
    {
        runner = BuiltHelpers.Restic();
        context = new ResticContext(Path.Combine(root, "repo"), "test-password", Path.Combine(root, "cache"), 2);
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(root, true);
        }
        catch (IOException)
        {
        }
    }

    private string Source(params (string Path, string Content)[] files)
    {
        var source = Path.Combine(root, "Source Folder");
        foreach (var (path, content) in files)
        {
            var full = Path.Combine(source, path);
            Directory.CreateDirectory(Path.GetDirectoryName(full)!);
            File.WriteAllText(full, content);
        }

        return source;
    }

    private async Task<ResticResult> Run(ResticInvocation invocation, Action<string>? onLine = null) =>
        await runner.RunAsync(invocation, onLine, TestContext.Current.CancellationToken);

    [Fact]
    public async Task BackupListsAndRestoresThisSystemsPathsThroughTheTreePathForm()
    {
        var platform = DesktopPlatform.Current;
        var source = Source(("Notes.txt", "hello"), (Path.Combine("Photos", "Holiday [2026].jpg"), "jpg"), (Path.Combine("Cache", "skip.tmp"), "tmp"), (Path.Combine("node_modules", "x.js"), "js"));
        var initialized = await Run(ResticCommand.Initialize(context));
        Assert.Equal(ResticExitCode.Success, initialized.ExitCode);

        var progress = new List<ResticMessage>();
        string[] excludes = platform.PathStyle.IgnoresCase ? [@"**\NODE_MODULES", Path.Combine(source, "cache")] : ["**/node_modules", Path.Combine(source, "Cache")];
        var backup = await Run(ResticCommand.Backup(context, [source], excludes, "test-pc", platform), line => progress.Add(ResticOutput.ParseLine(line)));
        Assert.Equal(ResticExitCode.Success, backup.ExitCode);
        var summary = Assert.Single(progress.OfType<ResticMessage.Summary>()).Value;
        Assert.Equal(2, summary.TotalFilesProcessed);

        var snapshotsResult = await Run(ResticCommand.Snapshots(context));
        var snapshots = ResticOutput.ParseSnapshots(snapshotsResult.Stdout);
        var snapshot = Assert.Single(snapshots);
        Assert.Equal("test-pc", snapshot.Hostname);
        var treeRoot = platform.PathStyle.ToTreePath(source);
        Assert.Equal(treeRoot, Assert.Single(SnapshotListing.Roots(snapshot.Paths, platform.PathStyle)).Path);

        var listResult = await Run(ResticCommand.Ls(context, snapshot.Id, treeRoot));
        var listing = SnapshotListing.Parse(listResult.Stdout, treeRoot);
        Assert.Equal(["Photos", "Notes.txt"], listing.Select(entry => entry.Name));
        Assert.True(listing[0].IsDirectory);

        var whole = Path.Combine(root, "Restore all");
        var restored = await Run(ResticCommand.Restore(context, snapshot.Id, whole, treeRoot));
        Assert.Equal(ResticExitCode.Success, restored.ExitCode);
        Assert.Equal("hello", File.ReadAllText(Path.Combine(whole, "Notes.txt")));
        Assert.True(File.Exists(Path.Combine(whole, "Photos", "Holiday [2026].jpg")));

        var photos = treeRoot + "/Photos";
        var picked = Path.Combine(root, "Restore picked");
        var pickedResult = await Run(ResticCommand.Restore(context, snapshot.Id, picked, photos, ["Holiday [2026].jpg"]));
        Assert.True(pickedResult.ExitCode == ResticExitCode.Success, pickedResult.Stderr);
        Assert.Equal("jpg", File.ReadAllText(Path.Combine(picked, "Holiday [2026].jpg")));
    }

    [Fact]
    public async Task UnixExcludesLeaveOutWhatTheAppSaysTheyExclude()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Windows file names cannot hold a backslash or a wildcard.");
        string[] names = ["report?.txt", "reportA.txt", @"report\a.txt", "[draft].txt", "Draft.txt"];
        var source = Source(names.Select(name => (name, name)).ToArray());
        string[] excludes = [@"report\?.txt", Exclusions.PatternForPath(Path.Combine(source, "[draft].txt"), PathStyle.Unix), "draft.txt"];
        await Run(ResticCommand.Initialize(context));
        await Run(ResticCommand.Backup(context, [source], excludes, "test-pc", DesktopPlatform.Linux));
        var snapshotsResult = await Run(ResticCommand.Snapshots(context));
        var snapshot = ResticOutput.ParseSnapshots(snapshotsResult.Stdout)[0];
        var target = Path.Combine(root, "Restored");

        await Run(ResticCommand.Restore(context, snapshot.Id, target, PathStyle.Unix.ToTreePath(source)));

        var restored = Directory.EnumerateFiles(target).Select(Path.GetFileName).ToHashSet();
        Assert.Equal(["Draft.txt", "reportA.txt", @"report\a.txt"], restored.Order(StringComparer.Ordinal));
        Assert.All(names, name => Assert.Equal(!restored.Contains(name), Exclusions.IsExcluded(Path.Combine(source, name), excludes, PathStyle.Unix)));
    }

    [Fact]
    public async Task SnapshotExcludeFilesPreservePatternOrderAndLiteralCharacters()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "The fixture uses Linux file names.");
        const string excluded = "drop$\r\n ";
        const string kept = "keep$\r\n ";
        var source = Source((excluded, "excluded"), (kept, "kept"), ("other", "excluded"));
        var style = PathStyle.Unix;
        var invocation = ResticCommand.Backup(context, [source], [], "test-pc", DesktopPlatform.Linux);
        List<string> patterns = [source + "/*", "!" + Exclusions.PatternForPath(Path.Combine(source, kept), style)];
        string filePath;

        await Run(ResticCommand.Initialize(context));
        using (var file = await DiskSnapshotRestic.WriteExcludeFileAsync(patterns, root, TestContext.Current.CancellationToken))
        {
            filePath = file.Name;
            var backup = await Run(DiskSnapshotRestic.WithExcludeFile(invocation, filePath, style));
            Assert.True(backup.ExitCode == ResticExitCode.Success, backup.Stderr);
        }

        Assert.False(File.Exists(filePath));
        var snapshots = await Run(ResticCommand.Snapshots(context));
        var snapshot = Assert.Single(ResticOutput.ParseSnapshots(snapshots.Stdout));
        var listing = await Run(ResticCommand.Ls(context, snapshot.Id, source));
        Assert.Equal(kept, Assert.Single(SnapshotListing.Parse(listing.Stdout, source)).Name);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public async Task ResticReadsAnExcludeFileLineExactlyWhenTheFileCanHoldIt(int pastLongest)
    {
        var source = Source(("a.txt", "a"));
        var style = DesktopPlatform.Current.PathStyle;
        string Pattern(int length) => Exclusions.PatternForPath(source, style) + style.Separator + new string('x', length);
        var longest = 64 * 1024;
        while (!DiskSnapshotRestic.CanExcludeFileHold(Pattern(longest)))
        {
            longest--;
        }

        var pattern = Pattern(longest + pastLongest);
        await Run(ResticCommand.Initialize(context));
        using var file = await DiskSnapshotRestic.WriteExcludeFileAsync([pattern], root, TestContext.Current.CancellationToken);

        var backup = await Run(DiskSnapshotRestic.WithExcludeFile(ResticCommand.Backup(context, [source], [], "test-pc", DesktopPlatform.Current), file.Name, style));

        var held = DiskSnapshotRestic.CanExcludeFileHold(pattern);
        Assert.Equal(pastLongest == 0, held);
        Assert.True(held == (backup.ExitCode == ResticExitCode.Success), backup.Stderr);
        Assert.Equal(!held, backup.Stderr.Contains("token too long", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ExcludesSplitBetweenArgumentsAndAnExcludeFileApplyInTheirOriginalOrder()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Disk snapshot backups run on Linux, whose arguments hold a pattern longer than an exclude file line.");
        var source = Source(("keep.txt", "kept"), ("drop.txt", "dropped"));
        var style = PathStyle.Unix;
        var folder = Exclusions.PatternForPath(source, style) + "/";
        List<string> patterns = [folder + new string('*', 64 * 1024) + ".txt", "!" + folder + "keep.txt"];
        var (lines, arguments) = DiskSnapshotRestic.SplitExcludes(patterns);
        await Run(ResticCommand.Initialize(context));
        using var file = await DiskSnapshotRestic.WriteExcludeFileAsync(lines, root, TestContext.Current.CancellationToken);

        var backup = await Run(DiskSnapshotRestic.WithExcludeFile(ResticCommand.Backup(context, [source], arguments, "test-pc", DesktopPlatform.Linux), file.Name, style));

        Assert.True(backup.ExitCode == ResticExitCode.Success, backup.Stderr);
        Assert.Equal([patterns[0]], arguments);
        var snapshots = await Run(ResticCommand.Snapshots(context));
        var snapshot = Assert.Single(ResticOutput.ParseSnapshots(snapshots.Stdout));
        var listing = await Run(ResticCommand.Ls(context, snapshot.Id, source));
        Assert.Equal("keep.txt", Assert.Single(SnapshotListing.Parse(listing.Stdout, source)).Name);
    }

    [Fact]
    public async Task LinuxDefaultsExcludeFromAHomeFolderWithABackslash()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Windows file names cannot hold a backslash.");
        var home = Path.Combine(root, @"a\b");
        Directory.CreateDirectory(Path.Combine(home, ".cache"));
        File.WriteAllText(Path.Combine(home, ".cache", "f"), "cache");
        File.WriteAllText(Path.Combine(home, "keep.txt"), "keep");
        await Run(ResticCommand.Initialize(context));
        await Run(ResticCommand.Backup(context, [home], Exclusions.Defaults(home, DesktopPlatform.Linux), "test-pc", DesktopPlatform.Linux));
        var snapshotsResult = await Run(ResticCommand.Snapshots(context));
        var snapshot = ResticOutput.ParseSnapshots(snapshotsResult.Stdout)[0];
        var target = Path.Combine(root, "Restored");

        await Run(ResticCommand.Restore(context, snapshot.Id, target, PathStyle.Unix.ToTreePath(home)));

        Assert.Equal(["keep.txt"], Directory.EnumerateFiles(target, "*", SearchOption.AllDirectories).Select(path => Path.GetRelativePath(target, path)));
    }

    [Fact]
    public async Task RestoreNeverOverwritesAnExistingFile()
    {
        var source = Source(("a.txt", "from backup"), ("b.txt", "only in backup"));
        await Run(ResticCommand.Initialize(context));
        await Run(ResticCommand.Backup(context, [source], [], "test-pc", DesktopPlatform.Current));
        var snapshotsResult = await Run(ResticCommand.Snapshots(context));
        var snapshot = ResticOutput.ParseSnapshots(snapshotsResult.Stdout)[0];
        var target = Directory.CreateDirectory(Path.Combine(root, "Existing")).FullName;
        File.WriteAllText(Path.Combine(target, "a.txt"), "mine");

        var restore = await Run(ResticCommand.Restore(context, snapshot.Id, target, PathStyle.Current.ToTreePath(source)));

        Assert.Equal(ResticExitCode.Success, restore.ExitCode);
        Assert.Equal("mine", File.ReadAllText(Path.Combine(target, "a.txt")));
        Assert.Equal("only in backup", File.ReadAllText(Path.Combine(target, "b.txt")));
    }

    [Fact]
    public async Task ForgetKeepsOnlyWhatTheRetentionPolicyKeepsForThisHost()
    {
        var source = Source(("a.txt", "1"));
        await Run(ResticCommand.Initialize(context));
        for (var index = 0; index < 3; index++)
        {
            File.WriteAllText(Path.Combine(source, "a.txt"), index.ToString(CultureInfo.InvariantCulture));
            await Run(ResticCommand.Backup(context, [source], [], "test-pc", DesktopPlatform.Current));
        }

        await Run(ResticCommand.Backup(context, [source], [], "other-pc", DesktopPlatform.Current));
        var forget = ResticCommand.Forget(context, "test-pc", RetentionPreset.LatestTwo.Retention())!;
        var forgotten = await Run(forget);
        Assert.Equal(ResticExitCode.Success, forgotten.ExitCode);
        var snapshotsResult = await Run(ResticCommand.Snapshots(context));
        var hosts = ResticOutput.ParseSnapshots(snapshotsResult.Stdout).Select(snapshot => snapshot.Hostname).Order().ToList();
        Assert.Equal(["other-pc", "test-pc", "test-pc"], hosts);
    }
}
