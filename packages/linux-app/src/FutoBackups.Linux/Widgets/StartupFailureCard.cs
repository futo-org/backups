using System.Windows.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public sealed class StartupFailureCard : IDisposable
{
    private readonly Bindings bindings;
    private readonly Gtk.Button retry;

    public StartupFailureCard(StartupFailureViewModel failure, int maxWidth, ICommand retryStart)
    {
        var (root, card) = Cards.Inline(maxWidth, 6, 6, Text.FlowCouldNotStartTitle);
        Root = root;
        bindings = new Bindings(root);
        var message = Cards.Message();
        var report = Gtk.Label.New(null);
        report.AddCssClass("caption");
        report.AddCssClass("dim-label");
        report.SetWrap(true);
        report.SetXalign(0);
        var dismiss = Gtk.Button.NewWithLabel(Text.CommonDismiss);
        var send = Gtk.Button.NewWithLabel(Text.StartupSendReport);
        retry = Gtk.Button.NewWithLabel(Text.CommonTryAgain);
        retry.AddCssClass("suggested-action");
        var buttons = Cards.Buttons();
        buttons.Append(dismiss);
        buttons.Append(send);
        buttons.Append(retry);
        card.Append(Cards.Heading(Text.FlowCouldNotStartTitle, true));
        card.Append(message);
        card.Append(report);
        card.Append(buttons);

        bindings.Text(message, failure, nameof(StartupFailureViewModel.Message), () => failure.Message);
        bindings.Text(report, failure, nameof(StartupFailureViewModel.ReportText), () => failure.ReportText);
        bindings.Visible(report, failure, nameof(StartupFailureViewModel.HasReportText), () => failure.HasReportText);
        bindings.On(failure, nameof(StartupFailureViewModel.ReportText), () => A11y.Announce(report, failure.ReportText, Gtk.AccessibleAnnouncementPriority.Medium));
        bindings.Visible(dismiss, failure, nameof(StartupFailureViewModel.CanDismiss), () => failure.CanDismiss);
        bindings.Command(dismiss, failure.DismissCommand);
        bindings.Command(send, failure.SendCommand, extra: () => failure.CanSend, extraSource: failure, extraNames: [nameof(StartupFailureViewModel.CanSend)]);
        bindings.Visible(retry, failure, nameof(StartupFailureViewModel.CanRetry), () => failure.CanRetry);
        bindings.Command(retry, retryStart);
        var pending = false;
        bindings.Notify(root, "child-revealed", () =>
        {
            root.SetVisible(root.GetRevealChild() || root.GetChildRevealed());
            if (!pending || !root.GetChildRevealed()) return;
            pending = false;
            A11y.Announce(message, failure.Message, Gtk.AccessibleAnnouncementPriority.High);
        });
        bindings.On(failure, nameof(StartupFailureViewModel.HasFailure), () =>
        {
            pending = failure.HasFailure && (pending || !root.GetRevealChild());
            root.SetVisible(failure.HasFailure || root.GetChildRevealed());
            root.SetRevealChild(failure.HasFailure);
        });
    }

    public Gtk.Revealer Root { get; }

    public bool FocusRetry() => Root.GetRevealChild() && retry.GetVisible() && retry.GetSensitive() && retry.GrabFocus();

    public void Dispose() => bindings.Dispose();
}
