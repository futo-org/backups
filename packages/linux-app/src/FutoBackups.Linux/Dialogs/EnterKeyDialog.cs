using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class EnterKeyDialog : IDisposable
{
    private const int Width = 520;

    private readonly Bindings bindings = new();
    private readonly KeyEntry entry;
    private readonly SheetHeight height;

    private EnterKeyDialog(FlowViewModel flow)
    {
        Dialog = Adw.Dialog.New();
        Dialog.SetContentWidth(Width);

        var subtitle = Gtk.Label.New(null);
        subtitle.AddCssClass("dim-label");
        subtitle.SetWrap(true);
        subtitle.SetXalign(0);
        entry = new KeyEntry(
            () => flow.EntryDraft,
            value => flow.EntryDraft = value,
            () => flow.EntryHint,
            () => flow.HasEntryError,
            flow.EnterKeyCommand,
            flow,
            [nameof(FlowViewModel.EntryDraft), nameof(FlowViewModel.EntryHint), nameof(FlowViewModel.HasEntryError)]);
        var error = Gtk.Label.New(null);
        error.AddCssClass("error");
        error.SetWrap(true);
        error.SetWrapMode(Pango.WrapMode.WordChar);
        error.SetSelectable(true);
        error.SetXalign(0);
        error.SetVisible(false);
        var action = Gtk.Button.NewWithLabel(flow.EntryActionLabel);
        action.AddCssClass("suggested-action");
        var actions = FormPage.Row(8, action, FormPage.Spinner(bindings, flow.EnterKeyCommand));

        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        content.SetMarginTop(12);
        content.SetMarginBottom(24);
        content.SetMarginStart(24);
        content.SetMarginEnd(24);
        content.Append(subtitle);
        content.Append(entry.Root);
        content.Append(error);
        content.Append(actions);
        var clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(600);
        clamp.SetChild(content);
        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetChild(clamp);
        var view = Adw.ToolbarView.New();
        view.AddTopBar(Adw.HeaderBar.New());
        view.SetContent(scroller);
        Dialog.SetChild(view);
        height = new SheetHeight(Dialog, view, Width);
        Dialog.FocusWidget = entry.TextView;

        bindings.On(flow, nameof(FlowViewModel.EntryTitle), () => Dialog.SetTitle(flow.EntryTitle));
        bindings.Text(subtitle, flow, nameof(FlowViewModel.EntrySubtitle), () => flow.EntrySubtitle);
        bindings.On(flow, nameof(FlowViewModel.EntryActionLabel), () => action.SetLabel(flow.EntryActionLabel));
        string? shownError = null;
        bindings.On(flow, [nameof(FlowViewModel.EntryError), nameof(FlowViewModel.HasEntryError)], () =>
        {
            error.SetText(flow.EntryError ?? string.Empty);
            if (error.GetVisible() != flow.HasEntryError)
            {
                error.SetVisible(flow.HasEntryError);
                height.FitSoon();
            }

            if (flow.EntryError is { Length: > 0 } now && now != shownError)
            {
                A11y.Announce(error, now, Gtk.AccessibleAnnouncementPriority.High);
            }

            shownError = flow.EntryError;
        });
        bindings.Command(action, flow.EnterKeyCommand);
        bindings.On(flow.EnterKeyCommand, nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning), () => Dialog.SetCanClose(!flow.EnterKeyCommand.IsRunning));
        A11y.DialogName(Dialog, flow.EntryTitle);
    }

    public Adw.Dialog Dialog { get; }

    public static EnterKeyDialog? Present(AppServices services, FlowViewModel flow, Action closed)
    {
        var dialog = new EnterKeyDialog(flow);
        void Closed()
        {
            dialog.Dispose();
            closed();
        }

        if (!services.Dialogs.Present(dialog.Dialog, Closed))
        {
            dialog.Dispose();
            return null;
        }

        if (services.Host.Window is { } window)
        {
            dialog.height.Follow(window, dialog.bindings);
        }

        return dialog;
    }

    public void ForceClose() => Dialog.ForceClose();

    public void Dispose()
    {
        height.Stop();
        entry.Dispose();
        bindings.Dispose();
    }
}
