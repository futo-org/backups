using System.Collections.Concurrent;
using System.Threading.Channels;

using FutoBackups.Core.Api;
using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Presentation;

public sealed class FlowViewModelTests : IDisposable
{
    private readonly string home = Directory.CreateTempSubdirectory("futo-flow-").FullName;
    private readonly FakePickers pickers = new();
    private readonly FakeDialogs dialogs = new();
    private readonly FakeFiles files = new();
    private readonly FakeUpdater updater = new();
    private readonly FakeShell shell = new();

    public void Dispose() => Directory.Delete(home, true);

    private FlowViewModel Flow(AppWorld world, PathStyle style, string? userFolder = null) =>
        new(world.Model(), new FakeKnownFolders(userFolder ?? home, style), pickers, dialogs, files, files, updater, shell);

    private async Task<FlowViewModel> SignedInFlowAsync(AppWorld world, PathStyle style)
    {
        var model = world.Model();
        await model.StartAsync();
        world.Platform.Posted = new();
        return new FlowViewModel(model, new FakeKnownFolders(home, style), pickers, dialogs, files, files, updater, shell);
    }

    private static async Task PumpUntilAsync(ConcurrentQueue<Action> posted, Func<bool> condition)
    {
        for (var attempt = 0; attempt < 200; attempt++)
        {
            while (posted.TryDequeue(out var action))
            {
                action();
            }

            if (condition()) return;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
    }

    private static async Task<Action> ReadPostedCallbackAsync(ChannelReader<Action> posted)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        return await posted.ReadAsync(deadline.Token);
    }

    private static async Task ApplyPostedCallbackAsync(ChannelReader<Action> posted)
    {
        var apply = await ReadPostedCallbackAsync(posted);
        apply();
    }

    [Fact]
    public async Task OnboardingMeasuresTheChosenFoldersOnThisSystem()
    {
        var documents = Directory.CreateDirectory(Path.Combine(home, nameof(StandardFolder.Documents))).FullName;
        await File.WriteAllBytesAsync(Path.Combine(documents, "notes.txt"), new byte[10], TestContext.Current.CancellationToken);
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Current;
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });
        await model.StartAsync();

        var posted = world.Platform.CapturePosts();
        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Current), pickers, dialogs, files, files, updater, shell);
        await ApplyPostedCallbackAsync(posted);

        var chosen = Assert.Single(flow.ChosenFolders);
        Assert.True(flow.IsFoldersStep);
        Assert.Equal((nameof(StandardFolder.Documents), documents, new FolderSize.Bytes(10).Text), (chosen.Name, chosen.Path, chosen.SizeText));
    }

    [Fact]
    public async Task OnboardingLeavesTheMountsABackupSkipsOutOfTheSize()
    {
        var documents = Directory.CreateDirectory(Path.Combine(home, nameof(StandardFolder.Documents))).FullName;
        await File.WriteAllBytesAsync(Path.Combine(documents, "notes.txt"), new byte[10], TestContext.Current.CancellationToken);
        var drive = Directory.CreateDirectory(Path.Combine(documents, "drive")).FullName;
        await File.WriteAllBytesAsync(Path.Combine(drive, "film.mkv"), new byte[100], TestContext.Current.CancellationToken);
        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Current;
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });
        await model.StartAsync();
        var mounts = new MountsUnder(drive);

        var posted = world.Platform.CapturePosts();
        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Current), pickers, dialogs, files, files, updater, shell, mounts);
        await ApplyPostedCallbackAsync(posted);

        Assert.Equal(new FolderSize.Bytes(10).Text, Assert.Single(flow.ChosenFolders).SizeText);
        Assert.Equal([documents], Assert.Single(mounts.Asked));
    }

    [Fact]
    public async Task MeasuredSizesReachTheViewOnlyThroughThePlatformsThread()
    {
        foreach (var (folder, bytes) in new[] { (StandardFolder.Documents, 10), (StandardFolder.Desktop, 20) })
        {
            var path = Directory.CreateDirectory(Path.Combine(home, folder.ToString())).FullName;
            await File.WriteAllBytesAsync(Path.Combine(path, "file.bin"), new byte[bytes], TestContext.Current.CancellationToken);
        }

        var world = new AppWorld();
        world.Platform.Desktop = DesktopPlatform.Current;
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });
        await model.StartAsync();
        var posted = world.Platform.CapturePosts();

        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Current), pickers, dialogs, files, files, updater, shell);
        var first = await ReadPostedCallbackAsync(posted);
        var second = await ReadPostedCallbackAsync(posted);

        var calculating = new FolderSize.Calculating().Text;
        Assert.All(flow.ChosenFolders, folder => Assert.Equal(calculating, folder.SizeText));
        first();
        second();

        Assert.Equal([new FolderSize.Bytes(10).Text, new FolderSize.Bytes(20).Text], flow.ChosenFolders.Select(folder => folder.SizeText));
    }

    [Theory]
    [InlineData("windows", @"C:\Data", @"c:\data", 1)]
    [InlineData("unix", "/data", "/Data", 2)]
    public async Task AnotherFolderIsAddedOnceMatchingTheSystemsCaseRules(string style, string first, string second, int count)
    {
        var world = new AppWorld();
        world.Platform.Desktop = style == "windows" ? DesktopPlatform.Windows : DesktopPlatform.Linux;
        using var flow = await SignedInFlowAsync(world, world.Platform.Desktop.PathStyle);
        var before = flow.ChosenFolders.Count;
        pickers.Results.Enqueue(first);
        pickers.Results.Enqueue(second);

        await flow.ChooseOtherFoldersCommand.ExecuteAsync(null);
        await flow.ChooseOtherFoldersCommand.ExecuteAsync(null);

        Assert.Equal(before + count, flow.ChosenFolders.Count);
        Assert.Equal(["folders", "folders"], pickers.Requests);
    }

    [Fact]
    public async Task TheUserFolderIsNamedAsTheWholeUserFolder()
    {
        var world = new AppWorld();
        using var flow = await SignedInFlowAsync(world, PathStyle.Windows);
        pickers.Results.Enqueue(home);

        await flow.ChooseOtherFoldersCommand.ExecuteAsync(null);

        Assert.Equal(Text.FlowEntireUserFolder, flow.ChosenFolders[^1].Name);
    }

    [Fact]
    public void QuittingAsksTheShellAndUpdateChoicesFollowTheUpdater()
    {
        updater.IsAvailable = false;
        using var flow = Flow(new AppWorld(), PathStyle.Windows);

        flow.QuitCommand.Execute(null);

        Assert.Equal(["quit"], shell.Calls);
        Assert.False(flow.UpdatesAvailable);
    }

    [Fact]
    public async Task FinishingWithARetentionThatDeletesResumedSnapshotsAsksFirst()
    {
        var world = new AppWorld();
        world.Engine.SnapshotList = [new Snapshot("snap-1", "snap-1", DateTimeOffset.Now, [@"C:\Data"], "test-pc", [], null, null, null)];
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });
        await model.StartAsync();
        dialogs.Confirms = false;
        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
        pickers.Results.Enqueue(@"C:\Data");
        await flow.ChooseOtherFoldersCommand.ExecuteAsync(null);
        flow.RetentionIndex = 0;

        await flow.FinishLaterCommand.ExecuteAsync(null);

        Assert.Single(dialogs.Shown);
        Assert.Equal([ConfirmKind.Destructive], dialogs.Kinds);
        Assert.True(model.NeedsOnboarding);
    }

    [Fact]
    public async Task AWriteOnceBackupFinishesOnboardingKeepingEverySnapshotWithoutAsking()
    {
        var world = new AppWorld();
        world.Engine.SnapshotList = [new Snapshot("snap-1", "snap-1", DateTimeOffset.Now, [@"C:\Data"], "test-pc", [], null, null, null)];
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });
        await model.StartAsync();
        model.UpdateConfig(config => config with { WriteOnce = true });
        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
        pickers.Results.Enqueue(@"C:\Data");
        await flow.ChooseOtherFoldersCommand.ExecuteAsync(null);

        flow.RetentionIndex = 0;
        await flow.FinishLaterCommand.ExecuteAsync(null);

        Assert.False(flow.CanChooseRetention);
        Assert.Equal(Array.IndexOf(RetentionPresets.All, RetentionPreset.Never), flow.RetentionIndex);
        Assert.Equal(Text.SettingsRetentionWriteOnce, flow.RetentionEffect);
        Assert.Empty(dialogs.Shown);
        Assert.False(model.NeedsOnboarding);
        Assert.Equal(SnapshotRetention.KeepAll, model.Config.SnapshotRetention);
    }

    [Fact]
    public async Task ContinuingAWriteOnceBackupLocksTheRetentionChoice()
    {
        var world = new AppWorld(withRepository: false);
        var repository = new RemoteRepository("repo-2", "test-pc", true, "connection-1");
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([repository], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, _) => true;
        var posted = new System.Collections.Concurrent.ConcurrentQueue<Action>();
        world.Platform.Posted = posted;
        var model = world.Model();
        model.UpdateConfig(config => config with { Folders = [], OnboardingCompletedAt = null });
        await model.StartAsync();
        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
        Assert.True(flow.CanChooseRetention);
        var raised = new List<string?>();
        flow.PropertyChanged += (_, args) => raised.Add(args.PropertyName);

        Assert.Null(await model.ChooseRepositoryAsync(repository, [repository]));
        while (posted.TryDequeue(out var action))
        {
            action();
        }

        Assert.False(flow.CanChooseRetention);
        Assert.Contains(nameof(FlowViewModel.CanChooseRetention), raised);
        Assert.Contains(nameof(FlowViewModel.RetentionIndex), raised);
        Assert.Equal(Array.IndexOf(RetentionPresets.All, RetentionPreset.Never), flow.RetentionIndex);
    }

    [Fact]
    public async Task TheSaveStepReadsTheRecoveryKeyOnceEachTimeItIsShown()
    {
        var world = new AppWorld();
        var model = world.Model();
        model.UpdateConfig(config => config with { RecoveryKeyConfirmedAt = null });
        await model.StartAsync();
        var before = world.Engine.KeyReads;
        var posted = new ConcurrentQueue<Action>();
        world.Platform.Posted = posted;

        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
        model.LastError = "first change";
        model.UpdateConfig(config => config with { Host = "study-pc" });
        await PumpUntilAsync(posted, () => flow.SaveKey.Length > 0);

        Assert.True(flow.IsSaveStep);
        Assert.Equal(EngineFixture.MasterKey, flow.SaveKey);
        Assert.Equal(before + 1, world.Engine.KeyReads);

        flow.SaveContinueCommand.Execute(null);
        flow.ViewKeyAgainCommand.Execute(null);
        model.LastError = null;
        await PumpUntilAsync(posted, () => flow.SaveKey.Length > 0);

        Assert.True(flow.IsSaveStep);
        Assert.Equal(before + 2, world.Engine.KeyReads);
    }

    [Fact]
    public async Task TheSaveStepCreatesTheRecoveryKeyAwayFromTheMainContext()
    {
        var world = new AppWorld(withRepository: false);
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        var model = world.Model();
        await model.StartAsync();
        var posted = new ConcurrentQueue<Action>();
        world.Platform.Posted = posted;
        var main = new MarkedContext();
        FlowViewModel? flow = null;

        await main.RunAsync(() =>
        {
            flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
            return Task.CompletedTask;
        });
        using var shown = flow!;
        await PumpUntilAsync(posted, () => shown.SaveKey.Length > 0);

        Assert.True(shown.IsSaveStep);
        Assert.Equal(EngineFixture.MasterKey, shown.SaveKey);
        Assert.NotSame(main, world.Engine.MasterKeyContext);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void TheUpdateChoiceStartsFromWhatTheUpdaterSuggests(bool suggested)
    {
        updater.AutomaticChecksByDefault = suggested;

        using var flow = Flow(new AppWorld(), PathStyle.Windows);

        Assert.Equal(suggested, flow.CheckForUpdates);
    }

    [Fact]
    public async Task EveryNewFolderPickedAtOnceIsChosen()
    {
        var world = new AppWorld();
        using var flow = await SignedInFlowAsync(world, PathStyle.Windows);
        var before = flow.ChosenFolders.Count;
        pickers.FolderBatches.Enqueue([@"C:\Data", @"C:\Photos", @"c:\data"]);

        await flow.ChooseOtherFoldersCommand.ExecuteAsync(null);

        Assert.Equal(before + 2, flow.ChosenFolders.Count);
        Assert.Equal([@"C:\Data", @"C:\Photos"], flow.ChosenFolders.TakeLast(2).Select(folder => folder.Path));
    }

    [Theory]
    [InlineData("1234")]
    [InlineData("")]
    public async Task LeavingTheSignedInKeyEntryForgetsWhatWasTypedAndItsError(string draft)
    {
        var world = new AppWorld();
        world.Engine.StoredKey = null;
        world.Account.Secrets.Delete(SecretKey.MasterKey);
        using var flow = await SignedInFlowAsync(world, PathStyle.Windows);
        flow.Model.ShowRecoveryKeyStep(new RecoveryKeyStep.ImportKey());
        flow.EntryDraft = draft;
        await flow.EnterKeyCommand.ExecuteAsync(null);
        Assert.True(flow.HasEntryError);

        flow.EntryBackCommand.Execute(null);

        Assert.Equal(string.Empty, flow.EntryDraft);
        Assert.False(flow.HasEntryError);
        Assert.Null(flow.Model.RecoveryKeyStep);
    }

    [Fact]
    public async Task AnotherKeyStepDoesNotShowTheErrorOfTheLastOne()
    {
        var desktop = new RemoteRepository("repo-a", "test-pc", false, "connection-1");
        var laptop = new RemoteRepository("repo-b", "laptop", false, "connection-1");
        var world = new AppWorld(withRepository: false);
        world.Engine.SetUp = () => Task.FromResult<RepositorySetup>(new RepositorySetup.ChooseExisting([desktop, laptop], EngineFixture.MasterKey));
        world.Engine.KeyOpens = (_, _) => false;
        using var flow = await SignedInFlowAsync(world, PathStyle.Windows);
        flow.Model.ShowRecoveryKeyStep(new RecoveryKeyStep.RepositoryKey(laptop, [desktop, laptop], false));
        flow.EntryDraft = RepositoryKeys.GenerateMasterKey();
        await flow.EnterKeyCommand.ExecuteAsync(null);
        Assert.True(flow.HasEntryError);

        flow.EntryBackCommand.Execute(null);
        flow.Model.ShowRecoveryKeyStep(new RecoveryKeyStep.NewBackupKey([desktop, laptop]));

        Assert.True(flow.IsEntryStep);
        Assert.False(flow.HasEntryError);
        Assert.NotEmpty(flow.EntryDraft);
    }

    [Fact]
    public async Task ASaveStepWhoseKeyCannotBeReadShowsNoKeyRatherThanAnOldOne()
    {
        var world = new AppWorld();
        var model = world.Model();
        model.UpdateConfig(config => config with { RecoveryKeyConfirmedAt = null });
        await model.StartAsync();
        var posted = new ConcurrentQueue<Action>();
        world.Platform.Posted = posted;
        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
        await PumpUntilAsync(posted, () => flow.SaveKey.Length > 0);
        flow.Saved = true;
        flow.SaveContinueCommand.Execute(null);
        world.Engine.StoredKey = null;

        flow.ViewKeyAgainCommand.Execute(null);
        await PumpUntilAsync(posted, () => !flow.Saved);

        Assert.True(flow.IsSaveStep);
        Assert.Equal(string.Empty, flow.SaveKey);
        Assert.False(flow.Saved);

        world.Engine.StoredKey = EngineFixture.MasterKey;
        model.LastError = "the store recovered";
        await PumpUntilAsync(posted, () => flow.SaveKey.Length > 0);

        Assert.Equal(EngineFixture.MasterKey, flow.SaveKey);
    }

    [Fact]
    public async Task ASaveStepWhoseKeyCannotBeReadSaysWhyKeepsContinueOffAndCanTryAgain()
    {
        var world = new AppWorld();
        var model = world.Model();
        model.UpdateConfig(config => config with { RecoveryKeyConfirmedAt = null });
        await model.StartAsync();
        world.Engine.StoredKeyFailure = new InvalidOperationException("the keyring is locked");
        var posted = new ConcurrentQueue<Action>();
        world.Platform.Posted = posted;

        using var flow = new FlowViewModel(model, new FakeKnownFolders(home, PathStyle.Windows), pickers, dialogs, files, files, updater, shell);
        await PumpUntilAsync(posted, () => flow.HasSaveKeyError);
        flow.Saved = true;

        Assert.True(flow.IsSaveStep);
        Assert.Equal(string.Empty, flow.SaveKey);
        Assert.Equal("the keyring is locked", flow.SaveKeyError);
        Assert.False(flow.SaveContinueCommand.CanExecute(null));

        world.Engine.StoredKeyFailure = null;
        flow.RetrySaveKeyCommand.Execute(null);
        await PumpUntilAsync(posted, () => flow.SaveKey.Length > 0);

        Assert.False(flow.HasSaveKeyError);
        Assert.Equal(EngineFixture.MasterKey, flow.SaveKey);
        Assert.False(flow.SaveContinueCommand.CanExecute(null));
        flow.Saved = true;
        Assert.True(flow.SaveContinueCommand.CanExecute(null));
    }

    private sealed class MountsUnder(string mount) : ISkippedMounts
    {
        public List<IReadOnlyList<string>> Asked { get; } = [];

        public Task<IReadOnlyList<DiskSnapshotUnit>> FindAsync(IReadOnlyList<string> folders, CancellationToken cancellation)
        {
            Asked.Add(folders);
            return Task.FromResult<IReadOnlyList<DiskSnapshotUnit>>([new DiskSnapshotUnit(mount, "fuse.rclone", DiskSnapshotSource.Skipped, DiskSnapshotReasons.Fuse)]);
        }
    }
}
