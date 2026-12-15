using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.Status;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class ShellViewModel : ModelViewModel
{
    private bool wasActive;

    public ShellViewModel(AppModel model)
        : base(model)
    {
        OnModelChanged();
    }

    public bool IsInFlow => FlowViewModel.StageOf(Model) != AppStage.Main;

    public bool IsInMain => !IsInFlow;

    public bool IsKeyEntryOverMain => Model.SignedIn && Model.RecoveryKeyStep is RecoveryKeyStep.ImportKey;

    public bool ShowsFlowPage => IsInFlow && !IsKeyEntryOverMain;

    public LoginState.Waiting? WaitingLogin => Model.SignedIn && Model.Login is LoginState.Waiting waiting ? waiting : null;

    [ObservableProperty]
    public partial string CompletionTitle { get; private set; } = string.Empty;

    [ObservableProperty]
    public partial string CompletionMessage { get; private set; } = string.Empty;

    [ObservableProperty]
    public partial StatusTint CompletionTint { get; private set; }

    [ObservableProperty]
    public partial bool IsCompletionOpen { get; set; }

    protected override void OnModelChanged()
    {
        if (Model.Activity is not null)
        {
            if (!wasActive)
            {
                wasActive = true;
                IsCompletionOpen = false;
            }

            return;
        }

        wasActive = false;
        if (Model.Completion is not { } completion) return;
        CompletionTitle = completion.Title;
        CompletionMessage = completion.Message;
        CompletionTint = completion.Tint;
        IsCompletionOpen = true;
        Model.Completion = null;
    }

    [RelayCommand]
    private void CancelLogin()
    {
        if (Model.Login is LoginState.Waiting)
        {
            Model.CancelLogin();
        }
    }
}
