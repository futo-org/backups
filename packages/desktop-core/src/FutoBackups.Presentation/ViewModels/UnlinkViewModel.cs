using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Models;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class UnlinkViewModel(AppModel model) : ObservableObject
{
    private readonly RecoveryKeyReveal recoveryKey = new();

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsKeyRevealed), nameof(IsKeyHidden))]
    public partial string? RevealedKey { get; private set; }

    public bool IsKeyRevealed => RevealedKey is not null;

    public bool IsKeyHidden => RevealedKey is null;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(CanUnlink))]
    [NotifyCanExecuteChangedFor(nameof(UnlinkCommand))]
    public partial bool Confirmed { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsAsking), nameof(CanUnlink))]
    [NotifyCanExecuteChangedFor(nameof(UnlinkCommand), nameof(RevealKeyCommand))]
    public partial bool IsUnlinking { get; private set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(CanUnlink))]
    [NotifyCanExecuteChangedFor(nameof(UnlinkCommand))]
    public partial bool IsRevealing { get; private set; }

    public bool IsAsking => !IsUnlinking;

    public bool CanUnlink => Confirmed && !IsUnlinking && !IsRevealing;

    [ObservableProperty]
    public partial bool IsFinished { get; private set; }

    public void HideRecoveryKey() => recoveryKey.Hide(key => RevealedKey = key);

    public void HideRecoveryKeyOnDeactivate() => recoveryKey.Hide(key => RevealedKey = key, deactivating: true);

    [RelayCommand(CanExecute = nameof(IsAsking))]
    private async Task RevealKeyAsync()
    {
        IsRevealing = true;
        try
        {
            await recoveryKey.ReadAsync(model, key => RevealedKey = key);
        }
        finally
        {
            IsRevealing = false;
        }
    }

    [RelayCommand(CanExecute = nameof(CanUnlink))]
    private async Task UnlinkAsync()
    {
        IsUnlinking = true;
        IsFinished = await model.ResetThisPcAsync();
        if (!IsFinished)
        {
            IsUnlinking = false;
        }
    }
}
