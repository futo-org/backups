using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public enum StackMove
{
    None,
    Push,
    Pop,
    Replace,
}

public sealed class ChangeRecoveryKeyDialog : IDisposable
{
    public const string Name = "change-recovery-key-dialog";
    public const string ExplainPage = "explain";
    public const string SavePage = "save";
    public const string ConfirmPage = "confirm";
    public const string ApplyingPage = "applying";
    public const string ResultPage = "result";
    public const string SavedCheck = "change-key-saved";
    public const string TypedEntry = "change-key-typed";
    public const string KeepsCurrentKeyRow = "change-key-keeps-current-key";

    private const int Width = 480;
    private const int MinimumWidth = 360;
    private const int MinimumHeight = 200;

    private readonly Bindings bindings = new();
    private readonly ChangeRecoveryKeyViewModel change;
    private readonly RecoveryKeyCard card;
    private readonly Adw.NavigationView navigation;
    private readonly Gtk.Entry typed;
    private readonly Gtk.Button primary;
    private readonly Gtk.Button close;
    private readonly SheetHeight height;
    private readonly List<Gtk.Label> headings = [];

    private ChangeRecoveryKeyDialog(AppServices services, ChangeRecoveryKeyViewModel change)
    {
        this.change = change;
        Dialog = Adw.Dialog.New();
        Dialog.SetName(Name);
        Dialog.SetContentWidth(Width);
        Dialog.SetSizeRequest(MinimumWidth, MinimumHeight);
        Dialog.SetCanClose(false);
        A11y.DialogName(Dialog, Text.SettingsChangeKeyTitle);

        var toasts = Adw.ToastOverlay.New();
        CardModel = new RecoveryKeyCardViewModel(services.Clipboard, services.Pickers, services.KeyFiles, services.KeyPrinter) { Key = change.NewKey };
        card = new RecoveryKeyCard(CardModel, () => toasts);

        var title = Adw.WindowTitle.New(string.Empty, string.Empty);
        close = DialogLayout.HeaderButton(change.CloseText);
        primary = DialogLayout.HeaderButton(change.PrimaryText, "suggested-action");
        var header = DialogLayout.Header(title, close, primary);

        var view = Adw.ToolbarView.New();
        height = new SheetHeight(Dialog, view, Width);
        typed = Gtk.Entry.New();
        navigation = Adw.NavigationView.New();
        navigation.SetPopOnEscape(false);
        navigation.Add(Page(ExplainPage, Text.SettingsChangeKeyTitle, Explain()));
        navigation.Add(Page(SavePage, Text.SettingsChangeKeySaveTitle, Save()));
        navigation.Add(Page(ConfirmPage, Text.SettingsChangeKeyConfirmTitle, Confirm()));
        navigation.Add(Page(ApplyingPage, Text.SettingsChangeKeyChanging, Applying()));
        navigation.Add(Page(ResultPage, Text.SettingsChangeKeyTitle, DialogLayout.Scrolling(Result())));

        view.AddTopBar(header);
        view.SetContent(navigation);
        toasts.SetChild(view);
        Dialog.SetChild(toasts);
        Dialog.SetDefaultWidget(primary);

        bindings.On(change, [nameof(ChangeRecoveryKeyViewModel.Title), nameof(ChangeRecoveryKeyViewModel.IsFinished)], () => title.SetTitle(change.IsFinished ? string.Empty : change.Title ?? string.Empty));
        DialogLayout.WhenNarrow(Dialog, bindings, narrow =>
        {
            title.SetVisible(!narrow);
            foreach (var heading in headings)
            {
                heading.SetVisible(narrow);
            }

            card.Compact = narrow;
            height.FitSoon();
        });
        bindings.On(change, nameof(ChangeRecoveryKeyViewModel.CloseText), () => DialogLayout.ShowLabel(close, change.CloseText));
        bindings.On(change, nameof(ChangeRecoveryKeyViewModel.PrimaryText), () => DialogLayout.ShowLabel(primary, change.PrimaryText));
        bindings.Enabled(primary, change.PrimaryCommand, () => change.CanUsePrimary, change, [nameof(ChangeRecoveryKeyViewModel.CanUsePrimary)]);
        bindings.Clicked(primary, Primary);
        bindings.Clicked(close, Close);
        DialogLayout.CloseAttempted(bindings, Dialog, Close);
        bindings.On(change, nameof(ChangeRecoveryKeyViewModel.Step), () =>
        {
            Show(Wanted(change.Step));
            height.FitSoon();
            DialogLayout.KeepFocusInside(Dialog, primary, close);
        });
    }

    public Adw.Dialog Dialog { get; }

    public RecoveryKeyCardViewModel CardModel { get; }

    public static Task ShowAsync(AppServices services)
    {
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var dialog = new ChangeRecoveryKeyDialog(services, new ChangeRecoveryKeyViewModel(services.Model));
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
        }

        return closed.Task;
    }

    public static IReadOnlyList<string> Wanted(ChangeKeyStep step) => step switch
    {
        ChangeKeyStep.Explain => [ExplainPage],
        ChangeKeyStep.Save => [ExplainPage, SavePage],
        ChangeKeyStep.Confirm => [ExplainPage, SavePage, ConfirmPage],
        ChangeKeyStep.Applying => [ApplyingPage],
        _ => [ResultPage],
    };

    public static StackMove Move(IReadOnlyList<string> shown, IReadOnlyList<string> wanted)
    {
        if (shown.SequenceEqual(wanted)) return StackMove.None;
        if (wanted.Count == shown.Count + 1 && shown.SequenceEqual(wanted.Take(shown.Count))) return StackMove.Push;
        if (wanted.Count == shown.Count - 1 && wanted.SequenceEqual(shown.Take(wanted.Count))) return StackMove.Pop;
        return StackMove.Replace;
    }

    public static bool Closes(ChangeRecoveryKeyViewModel change) => !change.IsApplying && change.CloseText.Length > 0;

    public void Dispose()
    {
        height.Stop();
        card.Dispose();
        bindings.Dispose();
    }

    private void Close()
    {
        if (Closes(change))
        {
            Dialog.ForceClose();
        }
    }

    private void Primary()
    {
        if (change.IsFinished)
        {
            Dialog.ForceClose();
        }
        else if (change.CanUsePrimary && change.PrimaryCommand.CanExecute(null))
        {
            change.PrimaryCommand.Execute(null);
        }
    }

    private void Show(IReadOnlyList<string> wanted)
    {
        switch (Move(Shown(), wanted))
        {
            case StackMove.Push:
                navigation.PushByTag(wanted[^1]);
                break;
            case StackMove.Pop:
                navigation.Pop();
                break;
            case StackMove.Replace:
                navigation.ReplaceWithTags([.. wanted]);
                break;
        }
    }

    private List<string> Shown()
    {
        var stack = navigation.GetNavigationStack();
        try
        {
            var tags = new List<string>();
            for (uint index = 0; index < stack.GetNItems(); index++)
            {
                if (stack.GetObject(index) is Adw.NavigationPage page && page.GetTag() is { } tag)
                {
                    tags.Add(tag);
                }
            }

            return tags;
        }
        finally
        {
            (stack as IDisposable)?.Dispose();
        }
    }

    private Adw.NavigationPage Page(string tag, string pageTitle, Gtk.Widget content)
    {
        var page = Adw.NavigationPage.NewWithTag(content, pageTitle, tag);
        page.SetCanPop(false);
        bindings.Signal<Adw.NavigationPage>(handler => page.OnShown += handler, handler => page.OnShown -= handler, (_, _) =>
        {
            height.FitSoon();
            FocusOn(tag);
        });
        return page;
    }

    private void FocusOn(string tag)
    {
        switch (tag)
        {
            case ConfirmPage:
                typed.GrabFocus();
                break;
            case ResultPage when primary.GetVisible():
                primary.GrabFocus();
                break;
            case ResultPage:
                close.GrabFocus();
                break;
        }
    }

    private Gtk.Label Heading(string text)
    {
        var heading = DialogLayout.Heading(text);
        headings.Add(heading);
        return heading;
    }

    private Gtk.ScrolledWindow Explain()
    {
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.Append(Point(LinuxIcons.Computer, Text.SettingsChangeKeyOnlyThisPc));
        list.Append(Point(LinuxIcons.StatusNames(StatusIcon.Key), Text.SettingsChangeKeyCurrentStops));
        list.Append(Point(LinuxIcons.Warning, Text.SettingsChangeKeyNoReencrypt));
        if (change.HasKeepsCurrentKeyWarning)
        {
            var keeps = Point(LinuxIcons.Warning, change.KeepsCurrentKeyWarning);
            keeps.SetName(KeepsCurrentKeyRow);
            keeps.AddCssClass("warning");
            list.Append(keeps);
        }

        var content = DialogLayout.Content();
        content.Append(Heading(Text.SettingsChangeKeyTitle));
        content.Append(DialogLayout.Paragraph(Text.SettingsChangeKeyExplain, "dim-label"));
        content.Append(list);
        return DialogLayout.Scrolling(content);
    }

    private static Adw.ActionRow Point(string[] icon, string text)
    {
        var image = LinuxIcons.Image(icon);
        A11y.Hidden(image);
        var row = Rows.Action(text);
        row.AddPrefix(image);
        return row;
    }

    private Gtk.ScrolledWindow Save()
    {
        var saved = DialogLayout.CheckRow(Text.SettingsChangeKeySavedCheck, SavedCheck, out var check);
        bindings.Check(check, change, nameof(ChangeRecoveryKeyViewModel.Saved), () => change.Saved, value => change.Saved = value);
        var content = DialogLayout.Content();
        content.Append(Heading(Text.SettingsChangeKeySaveTitle));
        content.Append(DialogLayout.Paragraph(Text.SettingsChangeKeySaveSubtitle, "dim-label"));
        content.Append(card.Root);
        content.Append(saved);
        return DialogLayout.Scrolling(content);
    }

    private Gtk.ScrolledWindow Confirm()
    {
        typed.SetName(TypedEntry);
        typed.SetActivatesDefault(true);
        typed.SetVisibility(false);
        typed.SetInputPurpose(Gtk.InputPurpose.Password);
        typed.SetInputHints(Gtk.InputHints.NoSpellcheck | Gtk.InputHints.NoEmoji | Gtk.InputHints.Private);
        if (Pango.Functions.AttrListFromString(Monospace.FamilyAttributes) is { } monospace)
        {
            typed.SetAttributes(monospace);
        }
        A11y.Label(typed, Text.SettingsChangeKeyNewKey);
        A11y.Description(typed, Text.SettingsChangeKeyConfirmSubtitle);
        bindings.Entry(typed, change, nameof(ChangeRecoveryKeyViewModel.Typed), () => change.Typed, value => change.Typed = value);

        var mismatch = DialogLayout.Paragraph(Text.KeyMismatch, "error");
        mismatch.SetVisible(false);
        bindings.On(change, nameof(ChangeRecoveryKeyViewModel.IsMismatched), () =>
        {
            if (mismatch.GetVisible() != change.IsMismatched)
            {
                mismatch.SetVisible(change.IsMismatched);
                height.FitSoon();
            }

            A11y.Invalid(typed, change.IsMismatched);
            if (change.IsMismatched)
            {
                A11y.Announce(mismatch, Text.KeyMismatch, Gtk.AccessibleAnnouncementPriority.High);
            }
        });

        var again = FlatButton(change.SecondaryText);
        bindings.On(change, nameof(ChangeRecoveryKeyViewModel.SecondaryText), () => DialogLayout.ShowLabel(again, change.SecondaryText));
        bindings.Command(again, change.ViewAgainCommand);

        var content = DialogLayout.Content();
        content.Append(Heading(Text.SettingsChangeKeyConfirmTitle));
        content.Append(DialogLayout.Paragraph(Text.SettingsChangeKeyConfirmSubtitle, "dim-label"));
        content.Append(typed);
        content.Append(mismatch);
        content.Append(again);
        return DialogLayout.Scrolling(content);
    }

    private static Gtk.Button FlatButton(string label)
    {
        var button = FormPage.Wrapping(Gtk.Button.NewWithLabel(label));
        button.AddCssClass("flat");
        button.SetHalign(Gtk.Align.Start);
        return button;
    }

    private static Gtk.ScrolledWindow Applying()
    {
        var spinner = Spinners.Create(32);
        spinner.SetHalign(Gtk.Align.Center);
        var changing = Gtk.Label.New(Text.SettingsChangeKeyChanging);
        changing.AddCssClass("title-3");
        changing.SetWrap(true);
        changing.SetJustify(Gtk.Justification.Center);
        var keepOpen = Gtk.Label.New(Text.SettingsChangeKeyKeepOpen);
        keepOpen.AddCssClass("dim-label");
        keepOpen.SetWrap(true);
        keepOpen.SetJustify(Gtk.Justification.Center);
        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        content.SetValign(Gtk.Align.Center);
        content.SetVexpand(true);
        content.SetMarginTop(24);
        content.SetMarginBottom(24);
        content.SetMarginStart(24);
        content.SetMarginEnd(24);
        content.Append(spinner);
        content.Append(changing);
        content.Append(keepOpen);
        return DialogLayout.Scrolling(content);
    }

    private Adw.StatusPage Result()
    {
        var status = Adw.StatusPage.New();
        status.AddCssClass("compact");
        bindings.On(change, [nameof(ChangeRecoveryKeyViewModel.Step), nameof(ChangeRecoveryKeyViewModel.ResultText)], () =>
        {
            status.SetIconName(change.Step == ChangeKeyStep.Failed ? LinuxIcons.Error[0] : LinuxIcons.Done[0]);
            status.SetTitle(change.IsFinished ? change.Title ?? string.Empty : string.Empty);
            status.SetDescription(Markup.Plain(change.ResultText));
            if (change.IsFinished)
            {
                A11y.Announce(status, $"{change.Title} {change.ResultText}", Gtk.AccessibleAnnouncementPriority.High);
            }
        });
        return status;
    }
}
