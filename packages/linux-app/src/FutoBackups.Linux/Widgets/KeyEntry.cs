using System.ComponentModel;
using System.Windows.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public sealed class KeyEntry : IDisposable
{
    public const string Placeholder = "0000 0000 0000 0000 …";

    private readonly Bindings bindings;
    private readonly Gtk.TextView text;

    public KeyEntry(Func<string> get, Action<string> set, Func<string> hint, Func<bool> invalid, ICommand submit, INotifyPropertyChanged source, string[] names)
    {
        var (draftName, hintName, invalidName) = (names[0], names[1], names[2]);
        var root = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
        Root = root;
        bindings = new Bindings(root);

        var title = Gtk.Label.New(Text.KeyRecoveryKey);
        title.AddCssClass("heading");
        title.SetXalign(0);

        text = Gtk.TextView.New();
        text.AddCssClass("monospace");
        text.SetWrapMode(Gtk.WrapMode.WordChar);
        text.SetAcceptsTab(false);
        text.SetTopMargin(12);
        text.SetBottomMargin(12);
        text.SetLeftMargin(12);
        text.SetRightMargin(12);
        text.SetInputHints(Gtk.InputHints.NoSpellcheck | Gtk.InputHints.NoEmoji | Gtk.InputHints.Private);
        // A realized GtkTextView offers its selection on the primary clipboard, where clipboard managers keep a selected key
        // without the password-manager hint a secret copy carries. Its own unrealize removes that clipboard from the buffer, so
        // the buffer gets it back just before.
        text.OnRealize += static (view, _) => ((Gtk.TextView)view).GetBuffer().RemoveSelectionClipboard(view.GetPrimaryClipboard());
        text.OnUnrealize += static (view, _) => ((Gtk.TextView)view).GetBuffer().AddSelectionClipboard(view.GetPrimaryClipboard());
        A11y.Label(text, Text.KeyRecoveryKey);

        var scroller = Gtk.ScrolledWindow.New();
        scroller.AddCssClass("card");
        scroller.AddCssClass("key-entry");
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetMinContentHeight(90);
        scroller.SetMaxContentHeight(160);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetChild(text);

        var placeholder = Gtk.Label.New(Placeholder);
        placeholder.AddCssClass("dim-label");
        placeholder.AddCssClass("monospace");
        placeholder.SetHalign(Gtk.Align.Start);
        placeholder.SetValign(Gtk.Align.Start);
        placeholder.SetMarginTop(12);
        placeholder.SetMarginBottom(12);
        placeholder.SetMarginStart(12);
        placeholder.SetMarginEnd(12);
        placeholder.SetCanTarget(false);
        A11y.Hidden(placeholder);

        var overlay = Gtk.Overlay.New();
        overlay.SetChild(scroller);
        overlay.AddOverlay(placeholder);

        var hintLabel = Gtk.Label.New(null);
        hintLabel.AddCssClass("caption");
        hintLabel.AddCssClass("dim-label");
        hintLabel.SetWrap(true);
        hintLabel.SetXalign(0);

        root.Append(title);
        root.Append(overlay);
        root.Append(hintLabel);

        var buffer = text.GetBuffer();
        var unhyphenated = Gtk.TextTag.New(null);
        unhyphenated.InsertHyphens = false;
        buffer.GetTagTable().Add(unhyphenated);
        bindings.Notify(buffer, "text", () =>
        {
            buffer.GetBounds(out var start, out var end);
            buffer.ApplyTag(unhyphenated, start, end);
        });
        bindings.Buffer(buffer, source, draftName, get, set);
        bindings.On(source, draftName, () => placeholder.SetVisible(string.IsNullOrEmpty(get())));
        bindings.Text(hintLabel, source, hintName, hint);
        var shownInvalid = false;
        bindings.On(source, invalidName, () =>
        {
            var now = invalid();
            hintLabel.SetVisible(!now);
            if (now)
            {
                scroller.AddCssClass("error");
            }
            else
            {
                scroller.RemoveCssClass("error");
            }

            if (now != shownInvalid)
            {
                shownInvalid = now;
                A11y.Invalid(text, now);
            }
        });

        var keys = Gtk.EventControllerKey.New();
        keys.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        bool Pressed(Gtk.EventControllerKey sender, Gtk.EventControllerKey.KeyPressedSignalArgs args)
        {
            if (args.Keyval is not (Gdk.Constants.KEY_Return or Gdk.Constants.KEY_KP_Enter) || args.State.HasFlag(Gdk.ModifierType.ShiftMask)) return false;
            if (submit.CanExecute(null))
            {
                submit.Execute(null);
            }

            return true;
        }

        keys.OnKeyPressed += Pressed;
        text.AddController(keys);
        bindings.OnDispose(() => keys.OnKeyPressed -= Pressed);
    }

    public Gtk.Widget Root { get; }

    public Gtk.TextView TextView => text;

    public void Focus() => text.GrabFocus();

    public void Dispose() => bindings.Dispose();
}
