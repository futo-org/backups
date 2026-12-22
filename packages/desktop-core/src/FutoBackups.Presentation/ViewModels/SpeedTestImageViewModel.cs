using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class SpeedTestImageViewModel(AppModel model, SpeedTestResult result, IPickers pickers, IClipboard clipboard) : ObservableObject
{
    private const string Extension = ".png";

    private readonly Dictionary<SpeedTestImageTheme, Task<byte[]>> drawings = [];
    private Task<byte[]>? shown;
    private bool? copied;

    public static IReadOnlyList<string> ThemeLabels => [Text.SpeedTestImageDark, Text.SpeedTestImageLight];

    public string Description { get; } = SpeedTestText.Summary(result);

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ThemeIndex))]
    public partial SpeedTestImageTheme Theme { get; private set; }

    public int ThemeIndex
    {
        get => (int)Theme;
        set
        {
            if (Enum.IsDefined((SpeedTestImageTheme)value) && value != ThemeIndex)
            {
                Theme = (SpeedTestImageTheme)value;
                _ = DrawAsync();
            }
        }
    }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasImage), nameof(IsDrawing), nameof(ShowsPreview))]
    [NotifyCanExecuteChangedFor(nameof(CopyCommand), nameof(SaveCommand))]
    public partial byte[]? Image { get; private set; }

    public bool HasImage => Image is not null;

    public bool IsDrawing => Image is null && !HasFailedToDraw;

    public bool ShowsPreview => HasImage || IsDrawing;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Error), nameof(HasError), nameof(IsDrawing), nameof(ShowsPreview))]
    private partial bool HasFailedToDraw { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Error), nameof(HasError))]
    private partial string SaveError { get; set; } = string.Empty;

    public string Error => HasFailedToDraw ? Text.SpeedTestImageFailed : SaveError;

    public bool HasError => Error.Length > 0;

    public string CopyLabel => copied switch
    {
        true => Text.CommonCopied,
        false => Text.CommonCopyFailed,
        null => Text.CommonCopy,
    };

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(SaveLabel))]
    public partial bool IsSaved { get; private set; }

    public string SaveLabel => IsSaved ? Text.CommonSaved : Text.SpeedTestSaveImage;

    public async Task DrawAsync()
    {
        var drawing = shown = DrawingOf(Theme);
        HasFailedToDraw = false;
        SaveError = string.Empty;
        SetCopied(null);
        IsSaved = false;
        Image = drawing.IsCompletedSuccessfully ? await drawing : null;
        try
        {
            var image = await drawing;
            if (drawing == shown) Image = image;
        }
        catch (Exception)
        {
            if (drawing == shown) HasFailedToDraw = true;
        }
    }

    private Task<byte[]> DrawingOf(SpeedTestImageTheme theme)
    {
        if (drawings.TryGetValue(theme, out var drawing) && !drawing.IsFaulted && !drawing.IsCanceled) return drawing;
        return drawings[theme] = model.DrawSpeedTestAsync(result, theme);
    }

    [RelayCommand(CanExecute = nameof(HasImage))]
    private async Task CopyAsync()
    {
        if (Image is not { } image) return;
        var succeeded = await CopiedAsync(image);
        if (ReferenceEquals(image, Image)) SetCopied(succeeded);
    }

    private async Task<bool> CopiedAsync(byte[] image)
    {
        try
        {
            return await clipboard.CopyImageAsync(image);
        }
        catch (Exception)
        {
            return false;
        }
    }

    [RelayCommand(CanExecute = nameof(HasImage))]
    private async Task SaveAsync()
    {
        if (Image is not { } image) return;
        try
        {
            if (await pickers.PickSaveFileAsync(Text.SpeedTestImageFileName, Text.SpeedTestImageType, Extension) is not { } path) return;
            await ReplaceAsync(path, image);
        }
        catch (Exception error)
        {
            if (ReferenceEquals(image, Image)) SaveError = string.Format(CultureInfo.CurrentCulture, Text.SpeedTestImageNotSaved, error.Message);
            return;
        }

        if (!ReferenceEquals(image, Image)) return;
        SaveError = string.Empty;
        IsSaved = true;
    }

    private static async Task ReplaceAsync(string path, byte[] image)
    {
        var temporary = $"{path}.{Guid.NewGuid():N}.tmp";
        try
        {
            await File.WriteAllBytesAsync(temporary, image);
            File.Move(temporary, path, true);
        }
        finally
        {
            File.Delete(temporary);
        }
    }

    private void SetCopied(bool? value)
    {
        copied = value;
        OnPropertyChanged(nameof(CopyLabel));
    }
}
