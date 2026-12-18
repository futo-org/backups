using System.Reflection;

using FutoBackups.Core.Engine;
using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;

using static FutoBackups.Linux.Pages.Flow.FlowView;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class S3StorageTests : IAsyncDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-s3-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");

    public S3StorageTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    [Fact]
    public void ChoosingS3OnTheWelcomeScreenPushesTheStoragePageWhichAlwaysPops()
    {
        var choosing = new FlowPosition(AppStage.Welcome, null, new LoginState.Idle(), 0, ShowsEntryBack: false, ChoosingS3: true);
        var chain = Chain(choosing)!;

        Assert.Equal([Welcome, Storage], chain);
        Assert.Equal([Welcome], Chain(choosing with { ChoosingS3 = false }));
        Assert.True(CanPop(Storage, choosing, chain));
        Assert.False(CanPop(Welcome, choosing, chain));
    }

    [Fact]
    public async Task TheStoragePageFollowsTheFlowAndItsBackButtonLeavesIt()
    {
        var flow = await FlowAsync();
        flow.ChooseS3Command.Execute(null);

        Assert.True(FlowPosition.Of(flow).ChoosingS3);
        Assert.Equal([Welcome, Storage], Chain(FlowPosition.Of(flow)));

        var back = BackCommand(Storage, flow)!;
        Assert.Same(flow.S3Form.CancelCommand, back);
        back.Execute(null);

        Assert.False(flow.IsChoosingS3);
        Assert.Equal([Welcome], Chain(FlowPosition.Of(flow)));
    }

    [Fact]
    public void TheStoragePageCannotBeLeftWhileTheFormIsBusy()
    {
        var choosing = new FlowPosition(AppStage.Welcome, null, new LoginState.Idle(), 0, ShowsEntryBack: false, ChoosingS3: true);
        var busy = choosing with { S3FormBusy = true };
        var chain = Chain(busy)!;

        Assert.Equal([Welcome, Storage], chain);
        Assert.False(CanPop(Storage, busy, chain));
        Assert.True(HoldsBack(busy));
        Assert.False(HoldsBack(choosing));
        Assert.False(HoldsBack(busy with { ChoosingS3 = false }));
    }

    [Fact]
    public async Task TheFlowHoldsBackWhileTheStorageFormChecks()
    {
        var flow = await FlowAsync();
        flow.ChooseS3Command.Execute(null);
        Fill(flow.S3Form, "photos");

        S3StorageForm.Run(flow.S3Form);

        Assert.True(FlowPosition.Of(flow).S3FormBusy);
        Assert.True(HoldsBack(FlowPosition.Of(flow)));
        Assert.False(CanPop(Storage, FlowPosition.Of(flow), Chain(FlowPosition.Of(flow))!));
        await Eventually(() => !flow.S3Form.IsBusy);

        Assert.False(HoldsBack(FlowPosition.Of(flow)));
        Assert.True(CanPop(Storage, FlowPosition.Of(flow), Chain(FlowPosition.Of(flow))!));
        Assert.True(flow.IsChoosingS3);
    }

    [Fact]
    public async Task TheFormChecksFirstThenOffersToConfirmUntilAFieldChanges()
    {
        var form = await FormAsync();
        Fill(form, "photos");

        Assert.Equal(S3FormStatus.None, S3StorageForm.StatusOf(form));
        Assert.Equal(Text.S3Check, S3StorageForm.PrimaryLabel(form));
        Assert.Same(form.CheckCommand, S3StorageForm.PrimaryCommand(form));

        S3StorageForm.Run(form);
        Assert.Equal(S3FormStatus.Checking, S3StorageForm.StatusOf(form));
        await Eventually(() => !form.IsBusy);

        Assert.Equal(S3FormStatus.Reachable, S3StorageForm.StatusOf(form));
        Assert.Equal(Text.CommonSave, S3StorageForm.PrimaryLabel(form));
        Assert.Same(form.ConfirmCommand, S3StorageForm.PrimaryCommand(form));

        form.Bucket = "videos";

        Assert.Equal(S3FormStatus.None, S3StorageForm.StatusOf(form));
        Assert.Equal(Text.S3Check, S3StorageForm.PrimaryLabel(form));
    }

    [Fact]
    public async Task AFailedCheckShowsItsErrorAndKeepsCheckAsTheAction()
    {
        var form = await FormAsync();
        Fill(form, "missing-bucket");

        S3StorageForm.Run(form);
        await Eventually(() => !form.IsBusy);

        Assert.Equal(S3FormStatus.Failed, S3StorageForm.StatusOf(form));
        Assert.False(string.IsNullOrEmpty(form.Error));
        Assert.Equal(Text.S3Check, S3StorageForm.PrimaryLabel(form));
    }

    [Fact]
    public async Task RunningWhileACheckIsBusyStartsNothingElse()
    {
        var form = await FormAsync();
        Fill(form, "photos");
        var started = 0;
        form.CheckCommand.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning) && form.CheckCommand.IsRunning)
            {
                started++;
            }
        };

        S3StorageForm.Run(form);
        S3StorageForm.Run(form);
        await Eventually(() => !form.IsBusy);

        Assert.Equal(1, started);
    }

    [Fact]
    public async Task TheSavedSecretHintShowsOnlyWhileTheSecretIsLeftEmpty()
    {
        var model = await ModelAsync(withS3: true, signedIn: false);
        Assert.Equal(string.Empty, S3StorageForm.SecretHint(new S3StorageFormViewModel(model, Text.CommonCancel, Text.CommonSave, () => { }, () => { })));

        model.Secrets().Set(SecretKey.S3SecretAccessKey, "stored-secret");
        var form = new S3StorageFormViewModel(model, Text.CommonCancel, Text.CommonSave, () => { }, () => { });

        Assert.Equal(Text.S3SecretUnchanged, S3StorageForm.SecretHint(form));
        form.SecretAccessKey = "new-secret";
        Assert.Equal(string.Empty, S3StorageForm.SecretHint(form));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task UnlinkingExplainsWhatStaysInEachPlace(bool withS3, bool signedIn)
    {
        var model = await ModelAsync(withS3, signedIn);

        var expected = !withS3 ? Text.SettingsUnlinkExplain : signedIn ? Text.SettingsUnlinkExplainBoth : Text.SettingsUnlinkExplainStorage;
        Assert.Equal(expected, UnlinkDialog.Explanation(model));
    }

    [Fact]
    public void AKeyChangeBlockerReplacesTheMissingHelperHint()
    {
        Assert.Equal("Back up to both first.", SecurityGroup.ChangeKeySubtitle("Back up to both first.", null));
        Assert.Equal(Text.SettingsChangeKeyNoHelper, SecurityGroup.ChangeKeySubtitle(null, null));
        Assert.Equal(string.Empty, SecurityGroup.ChangeKeySubtitle(null, "1.0.0"));
    }

    [Fact]
    public async Task TheDialogHooksOpenTheDeleteDialogForEachDestinationAndTheStorageDialog()
    {
        var opened = new List<string>();
        var dialogs = new LinuxDialogs(new WindowHost())
        {
            ShowDeleteBackup = destination =>
            {
                opened.Add($"delete:{destination}");
                return Task.CompletedTask;
            },
            ShowS3Storage = () =>
            {
                opened.Add("s3");
                return Task.CompletedTask;
            },
        };

        await dialogs.ShowDeleteBackupAsync();
        await dialogs.ShowDeleteBackupAsync(BackupDestination.S3);
        await dialogs.ShowS3StorageAsync();

        Assert.Equal(["delete:Futo", "delete:S3", "s3"], opened);
    }

    private static void Fill(S3StorageFormViewModel form, string bucket)
    {
        form.Endpoint = "https://s3.example.com";
        form.Region = "us-east-1";
        form.Bucket = bucket;
        form.AccessKeyId = "AKIDEXAMPLE";
        form.SecretAccessKey = "secret";
    }

    private static async Task Eventually(Func<bool> condition)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        while (!condition())
        {
            await Task.Delay(20, deadline.Token);
        }
    }

    private async Task<S3StorageFormViewModel> FormAsync()
    {
        var model = await ModelAsync(withS3: false, signedIn: false);
        return new S3StorageFormViewModel(model, Text.CommonCancel, Text.CommonSave, () => { }, () => { });
    }

    private async Task<FlowViewModel> FlowAsync()
    {
        var model = await ModelAsync(withS3: false, signedIn: false);
        model.GrantTelemetryConsent();
        var known = new LinuxKnownFolders(directory, UserDirectories.Parse(directory, string.Empty));
        var front = new LinuxDialogs(new WindowHost());
        var services = new NoServices();
        return new FlowViewModel(model, known, services, front, services, services, new LinuxUpdater(model), services);
    }

    private async Task<AppModel> ModelAsync(bool withS3, bool signedIn)
    {
        var platform = new StubPlatform(directory);
        if (withS3)
        {
            new ConfigStore(Path.Combine(MockServices.Folder, "config.json")).Save(AppConfig.Defaults(platform.ComputerName, platform.Home, platform.Desktop) with
            {
                S3 = S3Storage.Create("https://s3.example.com", "us-east-1", "photos", string.Empty, "AKIDEXAMPLE"),
            });
        }

        var model = MockServices.Model(platform);
        models.Add(model);
        if (signedIn)
        {
            model.Secrets().Set(SecretKey.AccessToken, "mock-token");
        }

        await model.StartAsync();
        return model;
    }

    private sealed class NoServices : IPickers, IClipboard, IBrowser, IAppShell
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<string?>(null);

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<IReadOnlyList<string>>([]);

        public Task<string?> PickFileAsync() => Task.FromResult<string?>(null);

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Task.FromResult<string?>(null);

        public bool Copy(string text) => true;

        public bool CopySecret(string text) => true;

        public void Open(Uri url)
        {
        }

        public void ShowFolders()
        {
        }

        public void Quit()
        {
        }
    }
}

internal static class AppModelSecrets
{
    public static ISecretStore Secrets(this AppModel model) =>
        ((IAccountService)typeof(AppModel).GetField("account", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(model)!).Secrets;
}
