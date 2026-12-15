using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public sealed class RecoveryKeyCard : IDisposable
{
    private const string SpinnerChild = "spinner";
    private const string KeyChild = "key";

    private readonly Bindings bindings;
    private readonly RecoveryKeyCardViewModel card;
    private readonly Gtk.Button copy;
    private readonly Gtk.Button save;
    private readonly Gtk.Button print;
    private readonly Adw.ButtonContent copyContent;
    private readonly Adw.ButtonContent saveContent;
    private readonly Adw.ButtonContent printContent;
    private readonly Gtk.Label key;
    private bool compact;

    public RecoveryKeyCard(RecoveryKeyCardViewModel card, Func<Adw.ToastOverlay> toasts)
    {
        this.card = card;
        var root = Gtk.Box.New(Gtk.Orientation.Vertical, 10);
        Root = root;
        bindings = new Bindings(root);

        var keyStack = Gtk.Stack.New();
        keyStack.SetTransitionType(Gtk.StackTransitionType.Crossfade);
        keyStack.AddNamed(Spinners.Create(24), SpinnerChild);
        key = Gtk.Label.New(null);
        foreach (var cssClass in new[] { "card", "title-3", "recovery-key" })
        {
            key.AddCssClass(cssClass);
        }

        key.SetAttributes(Pango.Functions.AttrListFromString(Monospace.KeyAttributes));
        key.SetJustify(Gtk.Justification.Center);
        key.SetHalign(Gtk.Align.Fill);
        key.SetWrap(true);
        key.SetWrapMode(Pango.WrapMode.Word);
        keyStack.AddNamed(key, KeyChild);

        var oneKey = Gtk.Label.New(Text.KeyOneKeySplitAcrossLines);
        oneKey.AddCssClass("caption");
        oneKey.AddCssClass("dim-label");
        oneKey.SetWrap(true);
        oneKey.SetXalign(0);

        (copy, copyContent) = Button(Text.CommonCopy);
        (save, saveContent) = Button(Text.CommonSaveToFile);
        (print, printContent) = Button(Text.CommonPrint);
        copy.SetName("copy-recovery-key");
        save.SetName("save-recovery-key");
        print.SetName("print-recovery-key");
        var buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        buttons.Append(copy);
        buttons.Append(save);
        buttons.Append(print);

        var note = Gtk.Label.New(null);
        note.AddCssClass("caption");
        note.AddCssClass("dim-label");
        note.SetWrap(true);
        note.SetXalign(0);

        root.Append(keyStack);
        root.Append(oneKey);
        root.Append(buttons);
        root.Append(note);

        bindings.On(card, nameof(RecoveryKeyCardViewModel.HasKey), () => keyStack.SetVisibleChildName(card.HasKey ? KeyChild : SpinnerChild));
        bindings.On(card, nameof(RecoveryKeyCardViewModel.KeyLines), () =>
        {
            key.SetText(Paired(card.KeyLines));
            A11y.Label(key, Text.KeyRecoveryKey);
        });
        bindings.On(card, [nameof(RecoveryKeyCardViewModel.CopyLabel), nameof(RecoveryKeyCardViewModel.IsCopied), nameof(RecoveryKeyCardViewModel.SaveLabel), nameof(RecoveryKeyCardViewModel.IsSaved)], ShowLabels);
        bindings.Command(copy, card.CopyCommand);
        bindings.Clicked(copy, () =>
        {
            if (!card.HasKey) return;
            if (card.IsCopied)
            {
                Toast(toasts(), Text.CommonCopied);
            }

            A11y.Announce(copy, card.CopyLabel, Gtk.AccessibleAnnouncementPriority.Medium);
        });
        bindings.Command(save, card.SaveCommand);
        bindings.Command(print, card.PrintCommand);
        var wasSaved = card.IsSaved;
        bindings.On(card, nameof(RecoveryKeyCardViewModel.IsSaved), () =>
        {
            if (card.IsSaved && !wasSaved)
            {
                Toast(toasts(), Text.CommonSaved);
                A11y.Announce(save, Text.CommonSaved, Gtk.AccessibleAnnouncementPriority.Medium);
            }

            wasSaved = card.IsSaved;
        });
        bindings.Visible(note, card, nameof(RecoveryKeyCardViewModel.HasNote), () => card.HasNote);
        bindings.On(card, nameof(RecoveryKeyCardViewModel.Note), () =>
        {
            note.SetText(card.Note);
            A11y.Announce(note, card.Note, Gtk.AccessibleAnnouncementPriority.Medium);
        });
    }

    public Gtk.Widget Root { get; }

    public bool Compact
    {
        get => compact;
        set
        {
            if (compact == value) return;
            compact = value;
            ShowLabels();
        }
    }

    public Gtk.Widget FocusTarget => copy;

    public void Dispose() => bindings.Dispose();

    public static string Paired(string lines) =>
        string.Join('\n', lines.Split('\n').Select(line => line.Split(' ') is [var a, var b, var c, var d] ? $"{a}\u00A0{b} {c}\u00A0{d}" : line));

    private static (Gtk.Button Button, Adw.ButtonContent Content) Button(string label)
    {
        var content = Adw.ButtonContent.New();
        content.SetLabel(label);
        content.SetCanShrink(true);
        content.SetUseUnderline(false);
        var button = Gtk.Button.New();
        button.SetChild(content);
        return (button, content);
    }

    private void ShowLabels()
    {
        Show(copy, copyContent, card.IsCopied ? LinuxIcons.Done[0] : LinuxIcons.Copy[0], card.CopyLabel, Text.CommonCopy);
        Show(save, saveContent, card.IsSaved ? LinuxIcons.Done[0] : LinuxIcons.Save[0], card.SaveLabel, Text.CommonSaveToFile);
        Show(print, printContent, LinuxIcons.Print[0], Text.CommonPrint, Text.CommonPrint);
    }

    private void Show(Gtk.Button button, Adw.ButtonContent content, string icon, string label, string name)
    {
        content.SetIconName(icon);
        content.SetLabel(label);
        if (compact)
        {
            button.SetIconName(icon);
        }
        else if (content.GetParent() != button)
        {
            button.SetChild(content);
        }

        button.SetTooltipText(label);
        A11y.Label(button, name);
    }

    private static void Toast(Adw.ToastOverlay overlay, string title)
    {
        var toast = Toaster.Plain(title);
        toast.SetTimeout(2);
        Toaster.Add(overlay, toast);
    }
}
