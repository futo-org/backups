using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public sealed class ErrorCard : IDisposable
{
    private readonly Bindings bindings;

    public ErrorCard(StatusViewModel status, IClipboard clipboard, Func<Adw.ToastOverlay> toasts)
    {
        var (root, card) = Cards.Inline(840, 6, 6, Text.ErrorSomethingWentWrong);
        Root = root;
        bindings = new Bindings(root);
        var message = Cards.Message();
        var copy = Gtk.Button.NewWithLabel(Text.CommonCopy);
        bindings.Clicked(copy, () =>
        {
            var toast = Adw.Toast.New(clipboard.Copy(status.ErrorText) ? Text.CommonCopied : Text.CommonCopyFailed);
            toast.SetUseMarkup(false);
            toasts().AddToast(toast);
        });
        var dismiss = Gtk.Button.NewWithLabel(Text.CommonDismiss);
        bindings.Command(dismiss, status.DismissErrorCommand);
        var buttons = Cards.Buttons();
        buttons.Append(copy);
        buttons.Append(dismiss);
        card.Append(Cards.Heading(Text.ErrorSomethingWentWrong, false));
        card.Append(message);
        card.Append(buttons);
        bindings.Text(message, status, nameof(StatusViewModel.ErrorText), () => status.ErrorText);
        string? announced = null;
        void AnnounceRevealedError()
        {
            var text = status.HasError ? status.ErrorText : string.Empty;
            if (text.Length == 0)
            {
                announced = null;
                return;
            }

            if (!root.GetChildRevealed() || text == announced) return;
            announced = text;
            A11y.Announce(message, Text.ErrorSomethingWentWrong + " " + text, Gtk.AccessibleAnnouncementPriority.Medium);
        }

        bindings.Notify(root, "child-revealed", () =>
        {
            root.SetVisible(root.GetRevealChild() || root.GetChildRevealed());
            AnnounceRevealedError();
        });
        bindings.On(status, [nameof(StatusViewModel.HasError), nameof(StatusViewModel.ErrorText)], () =>
        {
            root.SetVisible(status.HasError || root.GetChildRevealed());
            root.SetRevealChild(status.HasError);
            AnnounceRevealedError();
        });
    }

    public Gtk.Revealer Root { get; }

    public void Dispose() => bindings.Dispose();
}
