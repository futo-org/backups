using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class RecoveryKeyCardViewModel(IClipboard clipboard, IPickers pickers, IKeyFiles files, IKeyPrinter printer) : ObservableObject
{
    private bool? copied;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(KeyLines), nameof(FileText), nameof(HasKey))]
    [NotifyCanExecuteChangedFor(nameof(CopyCommand), nameof(SaveCommand), nameof(PrintCommand))]
    public partial string Key { get; set; } = string.Empty;

    public bool HasKey => Key.Length > 0;

    public string KeyLines => string.Join("\n", RepositoryKeys.DisplayLines(Key));

    public string FileText => Text.KeyFileTitle + "\n\n" + string.Join(" ", RepositoryKeys.DisplayLines(Key)) + "\n\n" + Text.KeyKeepItSafe + "\n";

    public bool IsCopied => copied == true;

    public string CopyLabel => copied switch
    {
        true => Text.CommonCopied,
        false => Text.CommonCopyFailed,
        null => Text.CommonCopy,
    };

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(SaveLabel))]
    public partial bool IsSaved { get; private set; }

    public string SaveLabel => IsSaved ? Text.CommonSaved : Text.CommonSaveToFile;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasNote))]
    public partial string Note { get; private set; } = string.Empty;

    public bool HasNote => Note.Length > 0;

    partial void OnKeyChanged(string value)
    {
        SetCopied(null);
        IsSaved = false;
        Note = string.Empty;
    }

    [RelayCommand(CanExecute = nameof(HasKey))]
    private void Copy() => SetCopied(clipboard.CopySecret(Key));

    [RelayCommand(CanExecute = nameof(HasKey))]
    private async Task SaveAsync()
    {
        var key = Key;
        var text = FileText;
        try
        {
            if (await pickers.PickSaveFileAsync(Text.KeyFileName, Text.CommonTextFile, ".txt") is not { } path || Key != key) return;
            await files.WriteSecretAsync(path, text);
        }
        catch (Exception)
        {
            if (Key == key)
            {
                Note = Text.KeyCouldNotSave;
            }

            return;
        }

        if (Key != key) return;
        Note = string.Empty;
        IsSaved = true;
    }

    [RelayCommand(CanExecute = nameof(HasKey))]
    private async Task PrintAsync()
    {
        var key = Key;
        bool printed;
        try
        {
            printed = await printer.PrintAsync(Text.KeyFileTitle, RepositoryKeys.DisplayLines(key), Text.KeyKeepItSafe);
        }
        catch (Exception)
        {
            printed = false;
        }

        if (Key == key)
        {
            Note = printed ? string.Empty : Text.KeyCouldNotPrint;
        }
    }

    private void SetCopied(bool? value)
    {
        copied = value;
        OnPropertyChanged(nameof(IsCopied));
        OnPropertyChanged(nameof(CopyLabel));
    }
}
