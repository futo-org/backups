using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class ServerEditorGroup : IDisposable
{
    private readonly Bindings bindings = new();

    public ServerEditorGroup(AppModel model)
    {
        Editor = new ServerEditorViewModel(model);
        var group = Adw.PreferencesGroup.New();
        group.SetTitle(Markup.Plain(Text.SettingsServer));
        group.SetDescription(Markup.Plain(Text.SettingsServerChangeSignsOut));

        var production = Gtk.Button.NewWithLabel(Text.SettingsServerProduction);
        var local = Gtk.Button.NewWithLabel(Text.SettingsServerLocalDev);
        var presets = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        presets.AddCssClass("linked");
        presets.SetValign(Gtk.Align.Center);
        presets.SetMarginStart(6);
        presets.Append(production);
        presets.Append(local);
        group.SetHeaderSuffix(presets);

        var url = Rows.Entry(Text.SettingsServerUrlName);
        url.SetInputPurpose(Gtk.InputPurpose.Url);
        url.SetShowApplyButton(true);
        url.SetTooltipText(Text.SettingsServerUrlPlaceholder);
        var error = Rows.Error();
        error.Set(Text.SettingsServerUrlError);
        group.Add(url);
        group.Add(error.Row);
        Root = group;

        var editor = Editor;
        bindings.Command(production, editor.UseProductionCommand);
        bindings.Command(local, editor.UseLocalDevelopmentCommand);
        bindings.Entry(url, editor, nameof(ServerEditorViewModel.Draft), () => editor.Draft, value => editor.Draft = value);
        bindings.CssClass(url, "error", editor, nameof(ServerEditorViewModel.IsInvalid), () => editor.IsInvalid);
        bindings.On(editor, nameof(ServerEditorViewModel.IsInvalid), () =>
        {
            error.Row.SetVisible(editor.IsInvalid);
            if (editor.IsInvalid)
            {
                A11y.Announce(url, Text.SettingsServerUrlError, Gtk.AccessibleAnnouncementPriority.High);
            }
        });
        void Apply() => Run(editor);
        void Applied(Adw.EntryRow sender, EventArgs args) => Apply();
        void Activated(Adw.EntryRow sender, EventArgs args) => Apply();
        url.OnApply += Applied;
        url.OnEntryActivated += Activated;
        bindings.OnDispose(() =>
        {
            url.OnApply -= Applied;
            url.OnEntryActivated -= Activated;
        });
    }

    public ServerEditorViewModel Editor { get; }

    public Gtk.Widget Root { get; }

    public void Dispose() => bindings.Dispose();

    private static void Run(ServerEditorViewModel editor)
    {
        if (editor.ApplyCommand.CanExecute(null))
        {
            editor.ApplyCommand.Execute(null);
        }
    }
}
