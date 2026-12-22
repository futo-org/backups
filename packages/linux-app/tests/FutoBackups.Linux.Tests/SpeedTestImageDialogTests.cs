using FutoBackups.Core.Onboarding;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class SpeedTestImageDialogTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-image-dialog-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public void ChoosingOtherColoursHidesTheOldImageUntilTheNewOneIsDrawn()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") is not null || Environment.GetEnvironmentVariable("DISPLAY") is not null, "needs a GTK display");
        Adw.Module.Initialize();
        Assert.SkipUnless(Gtk.Functions.InitCheck(), "could not open the GTK display");
        Adw.Functions.Init();

        using var model = MockServices.Model(new StubPlatform(directory), usePlatformInteractions: false, speedTestImages: new DarkOnly());
        var image = new SpeedTestImageViewModel(model, Result(), new NoPickers(), new GdkClipboard());
        using var dialog = new SpeedTestImageDialog(image);
        Assert.Equal(SpeedTestImageDialog.DrawingChild, dialog.Shown);

        _ = image.DrawAsync();
        Assert.Equal(SpeedTestImageDialog.ImageChild, dialog.Shown);

        image.ThemeIndex = (int)SpeedTestImageTheme.Light;
        Assert.Equal(SpeedTestImageDialog.DrawingChild, dialog.Shown);

        image.ThemeIndex = (int)SpeedTestImageTheme.Dark;
        Assert.Equal(SpeedTestImageDialog.ImageChild, dialog.Shown);
    }

    private static SpeedTestResult Result()
    {
        var measured = new SpeedTestMeasurement(10_000_000_000, [new SpeedTestStage(4, 94_000_000)]);
        return new SpeedTestResult(Guid.NewGuid(), DateTimeOffset.Now, SpeedTestTrigger.Manual, 4, measured, measured, null, "{}");
    }

    private sealed class NoPickers : IPickers
    {
        public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<string?>(null);

        public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => Task.FromResult<IReadOnlyList<string>>([]);

        public Task<string?> PickFileAsync() => Task.FromResult<string?>(null);

        public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension) => Task.FromResult<string?>(null);
    }

    private sealed class DarkOnly : ISpeedTestRunning
    {
        private static readonly byte[] Pixel = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");

        public Task<SpeedTestResult> RunAsync(SpeedTestRequest request, Action<SpeedTestEvent> onEvent, CancellationToken cancellation) => throw new NotSupportedException();

        public Task<byte[]> DrawAsync(SpeedTestResult result, SpeedTestImageTheme theme, CancellationToken cancellation) =>
            theme == SpeedTestImageTheme.Dark ? Task.FromResult(Pixel) : new TaskCompletionSource<byte[]>().Task;
    }
}
