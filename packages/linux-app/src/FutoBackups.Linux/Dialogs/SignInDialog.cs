using System.Globalization;

using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Dialogs;

public sealed class SignInDialog
{
    private SignInDialog(AppServices services, LoginState.Waiting login)
    {
        Dialog = Adw.Dialog.New();
        var bindings = new Bindings(Dialog);
        Dialog.SetTitle(Text.FlowSignInTitle);
        Dialog.SetContentWidth(420);
        A11y.DialogName(Dialog, Text.FlowSignInTitle);

        var check = Gtk.Label.New(Text.FlowCheckBrowserCode);
        check.SetWrap(true);
        check.SetJustify(Gtk.Justification.Center);
        var code = Gtk.Label.New(login.UserCode);
        code.AddCssClass("title-1");
        code.SetAttributes(Pango.Functions.AttrListFromString(Monospace.CodeAttributes));
        code.SetSelectable(true);
        code.SetHalign(Gtk.Align.Center);
        A11y.Label(code, string.Format(CultureInfo.CurrentCulture, Text.FlowDeviceCodeName, login.UserCode));

        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        var waiting = Gtk.Label.New(Text.FlowWaitingForApproval);
        waiting.AddCssClass("dim-label");
        var progress = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        progress.SetHalign(Gtk.Align.Center);
        progress.Append(spinner);
        progress.Append(waiting);

        var toasts = Adw.ToastOverlay.New();
        var openBrowser = Gtk.Button.NewWithLabel(Text.CommonOpenBrowser);
        openBrowser.AddCssClass("suggested-action");
        openBrowser.AddCssClass("pill");
        bindings.Clicked(openBrowser, () => services.Browser.Open(login.Url));
        var copy = Gtk.Button.NewWithLabel(Text.CommonCopyCode);
        copy.AddCssClass("pill");
        bindings.Clicked(copy, () =>
        {
            var toast = Adw.Toast.New(services.Clipboard.Copy(login.UserCode) ? Text.CommonCopied : Text.CommonCopyFailed);
            toast.SetUseMarkup(false);
            toasts.AddToast(toast);
        });
        var buttons = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        buttons.SetHalign(Gtk.Align.Center);
        buttons.Append(openBrowser);
        buttons.Append(copy);

        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        content.SetMarginTop(12);
        content.SetMarginBottom(24);
        content.SetMarginStart(24);
        content.SetMarginEnd(24);
        content.Append(check);
        content.Append(code);
        content.Append(progress);
        content.Append(buttons);

        var view = Adw.ToolbarView.New();
        view.AddTopBar(Adw.HeaderBar.New());
        view.SetContent(content);
        toasts.SetChild(view);
        Dialog.SetChild(toasts);
        Dialog.SetDefaultWidget(openBrowser);
        Dialog.FocusWidget = openBrowser;
    }

    public Adw.Dialog Dialog { get; }

    public static SignInDialog? Present(AppServices services, LoginState.Waiting login, Action closed)
    {
        var dialog = new SignInDialog(services, login);
        return services.Dialogs.Present(dialog.Dialog, closed) ? dialog : null;
    }

    public void ForceClose() => Dialog.ForceClose();
}
