using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class UnlinkDialog : IDisposable
{
    public const string Name = "unlink-dialog";
    public const string AskingChild = "asking";
    public const string UnlinkingChild = "unlinking";
    public const string ConfirmCheck = "unlink-confirm";
    public const string ShowKeyButton = "unlink-show-recovery-key";

    private const int Width = 500;
    private const int MinimumWidth = 360;
    private const int MinimumHeight = 200;

    private readonly Bindings bindings = new();
    private readonly UnlinkViewModel unlink;
    private readonly RecoveryKeyCard card;
    private readonly SheetHeight height;
    private readonly Gtk.Label heading = DialogLayout.Heading(Text.SettingsUnlinkDialogTitle);

    private UnlinkDialog(AppServices services, UnlinkViewModel unlink)
    {
        this.unlink = unlink;
        Dialog = Adw.Dialog.New();
        Dialog.SetName(Name);
        Dialog.SetContentWidth(Width);
        Dialog.SetSizeRequest(MinimumWidth, MinimumHeight);
        Dialog.SetCanClose(false);
        A11y.DialogName(Dialog, Text.SettingsUnlinkDialogTitle);

        var toasts = Adw.ToastOverlay.New();
        CardModel = new RecoveryKeyCardViewModel(services.Clipboard, services.Pickers, services.KeyFiles, services.KeyPrinter);
        card = new RecoveryKeyCard(CardModel, () => toasts);

        var cancel = DialogLayout.HeaderButton(Text.CommonCancel);
        var confirm = DialogLayout.HeaderButton(Text.SettingsUnlinkButton, "destructive-action");
        var title = Adw.WindowTitle.New(Text.SettingsUnlinkDialogTitle, string.Empty);
        var header = DialogLayout.Header(title, cancel, confirm);

        var view = Adw.ToolbarView.New();
        height = new SheetHeight(Dialog, view, Width);
        var stack = Gtk.Stack.New();
        stack.SetTransitionType(Gtk.StackTransitionType.Crossfade);
        stack.SetVhomogeneous(false);
        stack.AddNamed(Asking(Explanation(services.Model)), AskingChild);
        stack.AddNamed(Unlinking(), UnlinkingChild);

        view.AddTopBar(header);
        view.SetContent(stack);
        toasts.SetChild(view);
        Dialog.SetChild(toasts);

        bindings.Visible(cancel, unlink, nameof(UnlinkViewModel.IsAsking), () => unlink.IsAsking);
        bindings.Clicked(cancel, Close);
        bindings.Command(confirm, unlink.UnlinkCommand);
        bindings.On(unlink, nameof(UnlinkViewModel.IsUnlinking), () =>
        {
            stack.SetVisibleChildName(unlink.IsUnlinking ? UnlinkingChild : AskingChild);
            height.FitSoon();
            DialogLayout.KeepFocusInside(Dialog, cancel, confirm);
        });
        DialogLayout.CloseAttempted(bindings, Dialog, Close);
        DialogLayout.WhenNarrow(Dialog, bindings, narrow =>
        {
            title.SetVisible(!narrow);
            heading.SetVisible(narrow);
            card.Compact = narrow;
            height.FitSoon();
        });
        bindings.On(unlink, nameof(UnlinkViewModel.IsFinished), () =>
        {
            if (unlink.IsFinished)
            {
                Dialog.ForceClose();
            }
        });
    }

    public Adw.Dialog Dialog { get; }

    public RecoveryKeyCardViewModel CardModel { get; }

    public static string Explanation(AppModel model) =>
        model.Config.S3 is null ? Text.SettingsUnlinkExplain
        : model.HasSession ? Text.SettingsUnlinkExplainBoth
        : Text.SettingsUnlinkExplainStorage;

    public static Task ShowAsync(AppServices services)
    {
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var dialog = new UnlinkDialog(services, new UnlinkViewModel(services.Model));
        if (!services.Dialogs.Present(dialog.Dialog, () =>
        {
            dialog.Dispose();
            closed.TrySetResult();
        }))
        {
            dialog.Dispose();
            closed.TrySetResult();
        }
        else if (services.Host.Window is { } window)
        {
            dialog.height.Follow(window, dialog.bindings);
            dialog.HideKeyWhenInactive(window);
        }

        return closed.Task;
    }

    public void Dispose()
    {
        unlink.HideRecoveryKey();
        height.Stop();
        card.Dispose();
        bindings.Dispose();
    }

    private void Close()
    {
        if (!unlink.IsUnlinking)
        {
            Dialog.ForceClose();
        }
    }

    private void HideKeyWhenInactive(Gtk.Window window)
    {
        void Check()
        {
            if (!window.GetIsActive())
            {
                unlink.HideRecoveryKeyOnDeactivate();
            }
        }

        bindings.Notify(window, "is-active", Check);
        bindings.Signal<Gtk.Widget>(handler => Dialog.OnUnmap += handler, handler => Dialog.OnUnmap -= handler, (_, _) => unlink.HideRecoveryKey());
    }

    private Gtk.ScrolledWindow Asking(string explanation)
    {
        var show = Gtk.Button.NewWithLabel(Text.KeyShowRecoveryKey);
        show.SetName(ShowKeyButton);
        show.SetHalign(Gtk.Align.Start);
        var focus = new FocusReturn(show);
        bindings.Clicked(show, focus.Arm);
        bindings.Command(show, unlink.RevealKeyCommand);
        bindings.Visible(show, unlink, nameof(UnlinkViewModel.IsKeyHidden), () => unlink.IsKeyHidden);
        bindings.Visible(card.Root, unlink, nameof(UnlinkViewModel.IsKeyRevealed), () => unlink.IsKeyRevealed);
        void FollowKey()
        {
            if (unlink.RevealedKey is { } key)
            {
                if (!Dialog.GetMapped() || Dialog.GetRoot() is not Gtk.Window window || !window.GetIsActive())
                {
                    unlink.HideRecoveryKey();
                    return;
                }

                CardModel.Key = key;
            }
            else if (!CardModel.SaveCommand.IsRunning && !CardModel.PrintCommand.IsRunning)
            {
                CardModel.Key = string.Empty;
            }

            height.FitSoon();
        }

        bindings.On(unlink, nameof(UnlinkViewModel.RevealedKey), FollowKey);
        bindings.On(CardModel.SaveCommand, nameof(IAsyncRelayCommand.IsRunning), FollowKey);
        bindings.On(CardModel.PrintCommand, nameof(IAsyncRelayCommand.IsRunning), FollowKey);
        bindings.On(unlink, nameof(UnlinkViewModel.IsRevealing), () =>
        {
            if (unlink.IsRevealing)
            {
                focus.Displaced();
            }
            else
            {
                focus.Return(unlink.IsKeyRevealed ? card.FocusTarget : show);
            }
        });

        var confirmed = DialogLayout.CheckRow(Text.SettingsUnlinkConfirm, ConfirmCheck, out var check);
        bindings.Check(check, unlink, nameof(UnlinkViewModel.Confirmed), () => unlink.Confirmed, value => unlink.Confirmed = value);

        var content = DialogLayout.Content();
        content.Append(heading);
        content.Append(DialogLayout.Paragraph(explanation));
        content.Append(card.Root);
        content.Append(show);
        content.Append(confirmed);
        return DialogLayout.Scrolling(content);
    }

    private static Gtk.Box Unlinking()
    {
        var working = DialogLayout.Working(DialogLayout.Paragraph(Text.SettingsUnlinking), 16);
        working.SetHalign(Gtk.Align.Center);
        working.SetValign(Gtk.Align.Center);
        working.SetMarginTop(24);
        working.SetMarginBottom(24);
        working.SetMarginStart(24);
        working.SetMarginEnd(24);
        return working;
    }
}
