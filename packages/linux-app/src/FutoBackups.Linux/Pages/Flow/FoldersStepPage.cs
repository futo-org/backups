using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class FoldersStepPage : IFlowPage
{
    private readonly FlowContext context;
    private readonly FormPage scaffold;
    private readonly Dictionary<BundleChoice, Gtk.CheckButton> radios = [];
    private readonly Reconciler<ChosenFolder, string, Gtk.ListBoxRow> chosenRows;
    private readonly Dictionary<string, FolderRow> shown = [];
    private bool choosing;

    public FoldersStepPage(FlowContext context)
    {
        this.context = context;
        var flow = context.Flow;
        scaffold = FormPage.Scrolling(context, FlowView.Folders, Text.CommonFolders, Text.CommonChooseWhatToBackUp);
        var bindings = scaffold.Bindings;

        var bundles = Gtk.ListBox.New();
        bundles.AddCssClass("boxed-list");
        bundles.SetSelectionMode(Gtk.SelectionMode.None);
        Gtk.CheckButton? group = null;
        foreach (var choice in flow.Bundles)
        {
            var radio = Gtk.CheckButton.New();
            radio.SetValign(Gtk.Align.Center);
            if (group is not null)
            {
                radio.SetGroup(group);
            }

            group ??= radio;
            A11y.Label(radio, choice.Bundle.Title);
            var icon = LinuxIcons.Image(LinuxIcons.BundleNames(choice.Bundle.Bundle));
            A11y.Hidden(icon);
            var row = Rows.Action(choice.Bundle.Title, choice.Bundle.Detail);
            row.AddPrefix(icon);
            row.AddPrefix(radio);
            row.SetActivatableWidget(radio);
            bundles.Append(row);
            radios[choice] = radio;
            bindings.On(choice, nameof(BundleChoice.IsChosen), () => ShowChoice(choice));
            void Toggled(Gtk.CheckButton sender, EventArgs args) => Choose(choice);
            radio.OnToggled += Toggled;
            bindings.OnDispose(() => radio.OnToggled -= Toggled);
        }

        var chosen = Gtk.ListBox.New();
        chosen.AddCssClass("boxed-list");
        chosen.SetSelectionMode(Gtk.SelectionMode.None);
        var total = Rows.Action(Text.FlowTotal);
        total.SetActivatable(false);
        var totalSize = Gtk.Label.New(null);
        totalSize.AddCssClass("heading");
        totalSize.AddCssClass("numeric");
        total.AddSuffix(totalSize);
        bindings.Text(totalSize, flow, nameof(FlowViewModel.ChoiceTotal), () => flow.ChoiceTotal);
        chosenRows = Reconciler.ForListBox<ChosenFolder, string>(chosen, folder => folder.Path, Create, Update, total);
        bindings.On(flow, nameof(FlowViewModel.ChosenFolders), () =>
        {
            chosenRows.Reconcile(flow.ChosenFolders);
            foreach (var gone in shown.Keys.Except(chosenRows.Keys).ToList())
            {
                shown.Remove(gone, out var row);
                row?.Subscriptions.Dispose();
            }
        });

        var addContent = Adw.ButtonContent.New();
        addContent.SetIconName(LinuxIcons.Add[0]);
        addContent.SetLabel(Text.FlowChooseOtherFolders);
        addContent.SetCanShrink(true);
        addContent.SetUseUnderline(false);
        var add = Gtk.Button.New();
        add.SetChild(addContent);
        bindings.Command(add, flow.ChooseOtherFoldersCommand);
        var skips = Gtk.Label.New(Text.FlowAlwaysSkips);
        skips.AddCssClass("caption");
        skips.AddCssClass("dim-label");
        skips.SetHexpand(true);
        skips.SetXalign(1);
        skips.SetWrap(true);
        var addRow = FormPage.Row(12, add, skips);

        var error = scaffold.Error(flow, [nameof(FlowViewModel.FolderError)], () => flow.FolderError);
        var proceed = FormPage.Pill(Text.CommonContinue, suggested: true);
        bindings.Command(proceed, flow.FoldersContinueCommand, extra: () => !flow.ChooseOtherFoldersCommand.IsRunning, extraSource: flow.ChooseOtherFoldersCommand, extraNames: [nameof(IAsyncRelayCommand.IsRunning)]);

        var form = scaffold.Form;
        form.Append(bundles);
        form.Append(chosen);
        form.Append(addRow);
        form.Append(error);
        var checking = FormPage.Spinner(bindings, flow.FoldersContinueCommand);
        bindings.Sensitive(bundles, flow.FoldersContinueCommand, nameof(IAsyncRelayCommand.IsRunning), () => !flow.FoldersContinueCommand.IsRunning);
        bindings.Sensitive(chosen, flow.FoldersContinueCommand, nameof(IAsyncRelayCommand.IsRunning), () => !flow.FoldersContinueCommand.IsRunning);
        bindings.Sensitive(addRow, flow.FoldersContinueCommand, nameof(IAsyncRelayCommand.IsRunning), () => !flow.FoldersContinueCommand.IsRunning);
        form.Append(FormPage.Row(12, proceed, checking));
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public void Focus()
    {
        if (radios.FirstOrDefault(pair => pair.Key.IsChosen).Value is { } radio)
        {
            radio.GrabFocus();
        }
    }

    public void Dispose()
    {
        foreach (var row in shown.Values)
        {
            row.Subscriptions.Dispose();
        }

        scaffold.Dispose();
    }

    private void ShowChoice(BundleChoice choice)
    {
        var radio = radios[choice];
        if (radio.GetActive() == choice.IsChosen) return;
        var outer = choosing;
        choosing = true;
        try
        {
            radio.SetActive(choice.IsChosen);
        }
        finally
        {
            choosing = outer;
        }
    }

    private void Choose(BundleChoice choice)
    {
        if (choosing || !radios[choice].GetActive() || choice.IsChosen) return;
        choosing = true;
        try
        {
            var command = context.Flow.ChooseBundleCommand;
            if (command.CanExecute(choice))
            {
                command.Execute(choice);
            }
        }
        finally
        {
            choosing = false;
        }
    }

    private Gtk.ListBoxRow Create(ChosenFolder folder)
    {
        var known = context.Services.KnownFolders;
        var row = Rows.Action(folder.Name);
        row.SetActivatable(false);
        row.SetSubtitleLines(2);
        var icon = Gtk.Image.NewFromGicon(LinuxIcons.ForFolder(folder.Path, known.Home, known.Directories));
        A11y.Hidden(icon);
        row.AddPrefix(icon);
        var size = Gtk.Label.New(null);
        size.AddCssClass("dim-label");
        size.AddCssClass("numeric");
        row.AddSuffix(size);
        var remove = Gtk.Button.NewFromIconName(LinuxIcons.Remove[0]);
        remove.AddCssClass("flat");
        remove.SetValign(Gtk.Align.Center);
        remove.SetTooltipText(Text.CommonRemove);
        row.AddSuffix(remove);
        var parts = new FolderRow(row, size, remove) { Folder = folder };
        shown[folder.Path] = parts;
        parts.Subscriptions.Clicked(remove, () =>
        {
            var command = context.Flow.RemoveChosenFolderCommand;
            if (command.CanExecute(parts.Folder))
            {
                command.Execute(parts.Folder);
            }
        });
        Update(row, folder);
        return row;
    }

    private void Update(Gtk.ListBoxRow row, ChosenFolder folder)
    {
        var parts = shown[folder.Path];
        parts.Folder = folder;
        parts.Row.SetTitle(folder.Name);
        parts.Row.SetSubtitle(Format.AbbreviatedPath(folder.Path, context.Services.Model.Home, PathStyle.Unix));
        parts.Row.SetTooltipText(folder.Path);
        parts.Size.SetText(folder.SizeText);
        A11y.Label(parts.Remove, folder.RemoveLabel);
    }

    private sealed class FolderRow(Adw.ActionRow row, Gtk.Label size, Gtk.Button remove)
    {
        public Adw.ActionRow Row => row;

        public Gtk.Label Size => size;

        public Gtk.Button Remove => remove;

        public Bindings Subscriptions { get; } = new();

        public required ChosenFolder Folder { get; set; }
    }
}
