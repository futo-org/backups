using System.Windows.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages;

public sealed class FoldersPage : IPage
{
    public const string ActionGroup = "folders";
    public const string ExcludeFolderAction = "exclude-folder";
    public const string ExcludeFileAction = "exclude-file";

    private readonly AppServices services;
    private readonly Bindings bindings;
    private readonly Gtk.Overlay root;
    private readonly Gtk.Revealer dropHint;
    private readonly Gtk.Button addFolder;
    private readonly Adw.ButtonContent addFolderContent;
    private readonly Reconciler<FolderItem, string, Gtk.ListBoxRow> folderRows;
    private readonly Dictionary<string, FolderRow> shownRows = [];
    private readonly Adw.ExpanderRow builtIns;
    private readonly Adw.ActionRow restoreRow;
    private readonly List<Adw.PreferencesRow> builtInRows = [];
    private IReadOnlyList<ExclusionItem>? shownBuiltIns;
    private Bindings builtInBindings = new();
    private Func<IReadOnlyList<Gtk.Button>, Gtk.Widget>? focusAfterBuiltIns;
    private bool compact;
    private bool disposed;

    public FoldersPage(FoldersViewModel viewModel, AppServices services)
    {
        ViewModel = viewModel;
        this.services = services;
        root = Gtk.Overlay.New();
        root.AddCssClass("folders-page");
        bindings = new Bindings(root);

        (addFolder, addFolderContent) = AddFolderButton();
        var page = Adw.PreferencesPage.New();
        page.SetDescription(Markup.Plain(Text.FoldersSubtitle));
        page.Add(DropZone());
        page.Add(Presets());
        var (folderGroup, folderList) = FolderList();
        page.Add(folderGroup);
        page.Add(Excluded());
        builtIns = Rows.Expander(ViewModel.BuiltInHeader, Text.FoldersBuiltInSummary);
        restoreRow = Rows.Action(Text.FoldersRestoreBuiltIn);
        page.Add(BuiltIns());
        root.SetChild(page);

        dropHint = DropHint();
        root.AddOverlay(dropHint);
        DropTarget = Gtk.DropTarget.New(Gdk.FileList.GetGType(), Gdk.DragAction.Copy);
        AcceptDrops(DropTarget);
        root.AddController(DropTarget);
        root.InsertActionGroup(ActionGroup, Actions());

        folderRows = Reconciler.ForListBox<FolderItem, string>(folderList, folder => folder.Path, CreateRow, (_, folder) => shownRows[folder.Path].Update(folder), fallbackFocus: () => addFolder);
        bindings.On(ViewModel, nameof(FoldersViewModel.Folders), ShowFolders);
        bindings.On(services.Snapshots, nameof(DiskSnapshotStatus.Revision), ShowSnapshotLines);
    }

    public FoldersViewModel ViewModel { get; }

    public Gtk.DropTarget DropTarget { get; }

    public Gtk.Popover PatternPopover { get; private set; } = null!;

    public Adw.ExpanderRow BuiltInExpander => builtIns;

    public string Tag => MainWindow.Folders;

    public string Title => Text.CommonFolders;

    public Gtk.Widget Root => root;

    public Gtk.Widget? HeaderStart => addFolder;

    public bool Compact
    {
        get => compact;
        set
        {
            if (compact == value) return;
            compact = value;
            if (compact)
            {
                addFolder.SetIconName(LinuxIcons.Add[0]);
            }
            else if (addFolderContent.GetParent() != addFolder)
            {
                addFolder.SetChild(addFolderContent);
            }

            addFolder.SetTooltipText(Text.FoldersAddFolder);
            A11y.Label(addFolder, Text.FoldersAddFolder);
        }
    }

    internal Task PendingAdd { get; private set; } = Task.CompletedTask;

    public FolderRow? Row(string name) => shownRows.Values.FirstOrDefault(row => row.Item.Name == name);

    public void Shown() => services.Snapshots.Refresh();

    public void Hidden() => PatternPopover.Popdown();

    public void Dispose()
    {
        disposed = true;
        foreach (var row in shownRows.Values)
        {
            row.Dispose();
        }

        shownRows.Clear();
        builtInBindings.Dispose();
        bindings.Dispose();
        ViewModel.Dispose();
    }

    private (Gtk.Button Button, Adw.ButtonContent Content) AddFolderButton()
    {
        var content = Adw.ButtonContent.New();
        content.SetIconName(LinuxIcons.Add[0]);
        content.SetLabel(Text.FoldersAddFolder);
        content.SetCanShrink(true);
        content.SetUseUnderline(false);
        var button = Gtk.Button.New();
        button.SetChild(content);
        button.SetTooltipText(Text.FoldersAddFolder);
        A11y.Label(button, Text.FoldersAddFolder);
        bindings.Command(button, ViewModel.AddFolderCommand);
        return (button, content);
    }

    private Adw.PreferencesGroup DropZone()
    {
        var icon = LinuxIcons.Image(LinuxIcons.AddFolders, 48);
        icon.AddCssClass("accent");
        A11y.Hidden(icon);
        var title = CentredLabel(Text.FoldersDropHere, "title-3");
        var hint = CentredLabel(Text.FoldersDropHint, "dim-label");
        var zone = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
        zone.AddCssClass("drop-zone");
        zone.Append(icon);
        zone.Append(title);
        zone.Append(hint);
        var group = Adw.PreferencesGroup.New();
        group.Add(zone);
        bindings.Visible(group, ViewModel, nameof(FoldersViewModel.HasNoFolders), () => ViewModel.HasNoFolders);
        return group;
    }

    private Adw.PreferencesGroup Presets()
    {
        var group = Adw.PreferencesGroup.New();
        group.SetTitle(Markup.Plain(Text.FoldersPresets));
        foreach (var bundle in ViewModel.FolderBundles)
        {
            var row = Rows.Action(bundle.Title, bundle.Detail);
            row.SetActivatable(true);
            row.SetSensitive(bundle.Paths.Count > 0);
            var icon = LinuxIcons.Image(LinuxIcons.BundleNames(bundle.Bundle));
            A11y.Hidden(icon);
            row.AddPrefix(icon);
            var add = LinuxIcons.Image(LinuxIcons.Add);
            A11y.Hidden(add);
            row.AddSuffix(add);
            row.SetName("preset:" + bundle.Bundle);
            Activated(bindings, row, () => PendingAdd = Guard.Task(AddFoldersAsync(bundle.Paths, Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"))));
            group.Add(row);
        }

        bindings.Visible(group, ViewModel, nameof(FoldersViewModel.HasNoFolders), () => ViewModel.HasNoFolders);
        return group;
    }

    private (Adw.PreferencesGroup Group, Gtk.ListBox List) FolderList()
    {
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        A11y.Label(list, Text.CommonFolders);
        var group = Adw.PreferencesGroup.New();
        group.Add(list);
        bindings.Visible(group, ViewModel, nameof(FoldersViewModel.HasNoFolders), () => !ViewModel.HasNoFolders);
        return (group, list);
    }

    private Adw.PreferencesGroup Excluded()
    {
        var group = Adw.PreferencesGroup.New();
        group.SetTitle(Markup.Plain(Text.FoldersExcluded));
        group.SetDescription(Markup.Plain(Text.FoldersExcludedSubtitle));
        var summary = Rows.Action(Text.FoldersNothingExcluded);
        var showList = Gtk.Button.NewWithLabel(Text.FoldersShowList);
        showList.SetValign(Gtk.Align.Center);
        A11y.Label(showList, Text.FoldersShowListName);
        bindings.Command(showList, ViewModel.ShowExclusionsCommand);
        summary.AddSuffix(showList);
        bindings.On(ViewModel, [nameof(FoldersViewModel.HasExclusions), nameof(FoldersViewModel.ExclusionSummary)], () =>
        {
            var has = ViewModel.HasExclusions;
            summary.SetTitle(has ? ViewModel.ExclusionSummary : Text.FoldersNothingExcluded);
            showList.SetVisible(has);
            summary.SetActivatableWidget(has ? showList : null);
            A11y.NotLabelledByOthers(showList);
            if (has)
            {
                summary.RemoveCssClass("dim-label");
            }
            else
            {
                summary.AddCssClass("dim-label");
            }
        });
        group.Add(summary);
        group.Add(AddExclusions());
        return group;
    }

    private Gtk.Box AddExclusions()
    {
        var choices = Gio.Menu.New();
        choices.Append(Text.FoldersChooseFolder, $"{ActionGroup}.{ExcludeFolderAction}");
        choices.Append(Text.FoldersChooseFile, $"{ActionGroup}.{ExcludeFileAction}");
        var exclude = Adw.SplitButton.New();
        exclude.SetLabel(Text.FoldersAddFolderOrFile);
        exclude.SetCanShrink(true);
        exclude.SetDropdownTooltip(Text.FoldersAddFolderOrFile);
        exclude.SetMenuModel(choices);
        A11y.Label(exclude, Text.FoldersAddFolderOrFile);
        bindings.Signal<Adw.SplitButton>(handler => exclude.OnClicked += handler, handler => exclude.OnClicked -= handler, (_, _) => Execute(ViewModel.ExcludeFolderCommand));
        SensitiveWhileBoth(exclude, ViewModel.ExcludeFolderCommand, ViewModel.ExcludeFileCommand);

        var pattern = Gtk.MenuButton.New();
        pattern.SetLabel(Text.FoldersAddPattern);
        pattern.SetCanShrink(true);
        PatternPopover = PatternForm();
        pattern.SetPopover(PatternPopover);
        A11y.Label(pattern, Text.FoldersAddPattern);
        if (pattern.GetFirstChild() is Gtk.ToggleButton toggle)
        {
            A11y.Label(toggle, Text.FoldersAddPattern);
        }

        var buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        buttons.SetHalign(Gtk.Align.Start);
        buttons.SetMarginTop(12);
        buttons.Append(exclude);
        buttons.Append(pattern);
        return buttons;
    }

    private Gtk.Popover PatternForm()
    {
        var popover = Gtk.Popover.New();
        popover.SetAutohide(true);
        popover.SetHasArrow(true);
        var heading = Gtk.Label.New(Text.FoldersExcludePattern);
        heading.AddCssClass("heading");
        heading.SetXalign(0);
        var caption = Gtk.Label.New(Text.FoldersPattern);
        caption.AddCssClass("caption-heading");
        caption.SetXalign(0);
        var entry = Gtk.Entry.New();
        entry.SetName("pattern-entry");
        entry.SetPlaceholderText(Text.FoldersPatternPlaceholder);
        entry.AddCssClass("monospace");
        entry.SetActivatesDefault(true);
        entry.SetInputHints(Gtk.InputHints.NoSpellcheck);
        caption.SetMnemonicWidget(entry);
        A11y.Description(entry, Text.FoldersPatternHint);
        bindings.Entry(entry, ViewModel, nameof(FoldersViewModel.PatternDraft), () => ViewModel.PatternDraft, draft => ViewModel.PatternDraft = draft);
        var error = Wrapped(null, 40, "error", "caption");
        var hint = Wrapped(Text.FoldersPatternHint, 40, "dim-label", "caption");
        bindings.Visible(hint, ViewModel, nameof(FoldersViewModel.ShowsPatternHint), () => ViewModel.ShowsPatternHint);
        string? shownError = null;
        bindings.On(ViewModel, [nameof(FoldersViewModel.PatternError), nameof(FoldersViewModel.HasPatternError)], () =>
        {
            var invalid = ViewModel.HasPatternError;
            error.SetText(ViewModel.PatternError ?? string.Empty);
            error.SetVisible(invalid);
            if (invalid)
            {
                entry.AddCssClass("error");
            }
            else
            {
                entry.RemoveCssClass("error");
            }

            A11y.Invalid(entry, invalid);
            if (ViewModel.PatternError is { Length: > 0 } now && now != shownError)
            {
                A11y.Announce(error, now, Gtk.AccessibleAnnouncementPriority.High);
            }

            shownError = ViewModel.PatternError;
        });

        var cancel = Gtk.Button.NewWithLabel(Text.CommonCancel);
        bindings.Clicked(cancel, popover.Popdown);
        var add = Gtk.Button.NewWithLabel(Text.CommonAdd);
        add.AddCssClass("suggested-action");
        bindings.Command(add, ViewModel.AddPatternCommand);
        var buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        buttons.SetHalign(Gtk.Align.End);
        buttons.Append(cancel);
        buttons.Append(add);

        var form = Gtk.Box.New(Gtk.Orientation.Vertical, 10);
        form.SetSizeRequest(320, -1);
        form.Append(heading);
        form.Append(caption);
        form.Append(entry);
        form.Append(error);
        form.Append(hint);
        form.Append(buttons);
        popover.SetChild(form);
        popover.SetDefaultWidget(add);

        bindings.Signal<Gtk.Widget>(handler => popover.OnShow += handler, handler => popover.OnShow -= handler, (_, _) =>
        {
            ViewModel.ResetPattern();
            entry.GrabFocus();
        });
        ViewModel.PatternAdded += popover.Popdown;
        bindings.OnDispose(() => ViewModel.PatternAdded -= popover.Popdown);
        return popover;
    }

    private Adw.PreferencesGroup BuiltIns()
    {
        builtIns.SetShowEnableSwitch(false);
        builtIns.SetName("builtin-exclusions");
        bindings.On(ViewModel, nameof(FoldersViewModel.BuiltInHeader), () => builtIns.SetTitle(ViewModel.BuiltInHeader));
        bindings.TwoWay(
            builtIns.GetExpanded,
            builtIns.SetExpanded,
            edited => bindings.Notify(builtIns, "expanded", edited),
            ViewModel,
            [nameof(FoldersViewModel.IsBuiltInExpanded)],
            () => ViewModel.IsBuiltInExpanded,
            expanded =>
            {
                if (expanded != ViewModel.IsBuiltInExpanded)
                {
                    Execute(ViewModel.ToggleBuiltInsCommand);
                }
            });

        restoreRow.SetActivatable(true);
        restoreRow.SetName("restore-builtins");
        var undo = LinuxIcons.Image(LinuxIcons.Undo);
        A11y.Hidden(undo);
        restoreRow.AddPrefix(undo);
        Activated(bindings, restoreRow, () =>
        {
            focusAfterBuiltIns = _ => builtIns;
            Execute(ViewModel.RestoreBuiltInExclusionsCommand);
        });
        bindings.On(ViewModel, [nameof(FoldersViewModel.BuiltInExclusions), nameof(FoldersViewModel.IsMissingBuiltIns)], ShowBuiltIns);

        var group = Adw.PreferencesGroup.New();
        group.Add(builtIns);
        return group;
    }

    private void ShowBuiltIns()
    {
        restoreRow.SetVisible(ViewModel.IsMissingBuiltIns);
        var items = ViewModel.BuiltInExclusions;
        if (shownBuiltIns is not null && items.SequenceEqual(shownBuiltIns)) return;
        shownBuiltIns = items;
        foreach (var row in builtInRows)
        {
            builtIns.Remove(row);
        }

        builtInRows.Clear();
        builtInBindings.Dispose();
        builtInBindings = new Bindings();
        var stops = new List<Gtk.Button>();
        foreach (var item in items)
        {
            var row = Rows.Action(item.Label);
            row.AddCssClass("monospace");
            row.SetTooltipText(item.Pattern);
            var stop = Gtk.Button.NewFromIconName(LinuxIcons.Dismiss[0]);
            stop.AddCssClass("flat");
            stop.AddCssClass("circular");
            stop.SetValign(Gtk.Align.Center);
            stop.SetTooltipText(Text.FoldersStopExcluding);
            A11y.Label(stop, item.RemoveLabel);
            var index = stops.Count;
            builtInBindings.Clicked(stop, () =>
            {
                focusAfterBuiltIns = shown => index < shown.Count ? shown[index] : restoreRow.GetVisible() ? restoreRow : builtIns;
                Execute(item.Remove, item.Pattern);
            });
            row.AddSuffix(stop);
            stops.Add(stop);
            AddBuiltInRow(row);
        }

        AddBuiltInRow(restoreRow);
        if (focusAfterBuiltIns is { } focus)
        {
            focusAfterBuiltIns = null;
            focus(stops).GrabFocus();
        }
    }

    private void AddBuiltInRow(Adw.PreferencesRow row)
    {
        builtIns.AddRow(row);
        builtInRows.Add(row);
    }

    private static Gtk.Revealer DropHint()
    {
        var icon = LinuxIcons.Image(LinuxIcons.AddFolders, 48);
        icon.AddCssClass("accent");
        A11y.Hidden(icon);
        var label = Gtk.Label.New(Text.FoldersBackUp);
        label.AddCssClass("title-2");
        var centre = Gtk.Box.New(Gtk.Orientation.Vertical, 8);
        centre.SetHalign(Gtk.Align.Center);
        centre.SetValign(Gtk.Align.Center);
        centre.SetHexpand(true);
        centre.SetVexpand(true);
        centre.Append(icon);
        centre.Append(label);
        var frame = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        frame.AddCssClass("drop-frame");
        frame.SetMarginTop(12);
        frame.SetMarginBottom(12);
        frame.SetMarginStart(12);
        frame.SetMarginEnd(12);
        frame.Append(centre);
        var overlay = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        overlay.AddCssClass("drop-overlay");
        overlay.Append(frame);
        var revealer = Gtk.Revealer.New();
        revealer.SetTransitionType(Gtk.RevealerTransitionType.Crossfade);
        revealer.SetRevealChild(false);
        revealer.SetCanTarget(false);
        revealer.SetHalign(Gtk.Align.Fill);
        revealer.SetValign(Gtk.Align.Fill);
        revealer.SetChild(overlay);
        return revealer;
    }

    private void AcceptDrops(Gtk.DropTarget target)
    {
        Gdk.DragAction Entered(Gtk.DropTarget sender, Gtk.DropTarget.EnterSignalArgs args)
        {
            dropHint.SetRevealChild(!ViewModel.HasNoFolders);
            return Gdk.DragAction.Copy;
        }

        void Left(Gtk.DropTarget sender, EventArgs args) => dropHint.SetRevealChild(false);

        bool Dropped(Gtk.DropTarget sender, Gtk.DropTarget.DropSignalArgs args)
        {
            dropHint.SetRevealChild(false);
            var runtime = Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR");
            var candidates = FolderDrops.Candidates(FolderDrops.Files(args.Value), runtime);
            if (candidates.Count == 0) return false;
            PendingAdd = Guard.Task(AddFoldersAsync(candidates, runtime));
            return true;
        }

        bindings.Signal<Gtk.DropTarget, Gtk.DropTarget.EnterSignalArgs, Gdk.DragAction>(handler => target.OnEnter += handler, handler => target.OnEnter -= handler, Entered, 0);
        bindings.Signal<Gtk.DropTarget>(handler => target.OnLeave += handler, handler => target.OnLeave -= handler, Left);
        bindings.Signal<Gtk.DropTarget, Gtk.DropTarget.DropSignalArgs, bool>(handler => target.OnDrop += handler, handler => target.OnDrop -= handler, Dropped, false);
    }

    private async Task AddFoldersAsync(IReadOnlyList<string> paths, string? runtime)
    {
        var folders = await Task.Run(() => NativePath.Folders(paths, runtime));
        if (disposed || folders.Count == 0) return;
        ViewModel.AddFolders(folders);
    }

    private Gio.SimpleActionGroup Actions()
    {
        var group = Gio.SimpleActionGroup.New();
        var folder = GLib.VariantType.New("s");
        var show = Gio.SimpleAction.New(FolderRow.ShowFolderAction, folder);
        bindings.Action(show, ViewModel.ShowInExplorerCommand, FolderFor);
        var remove = Gio.SimpleAction.New(FolderRow.RemoveFolderAction, folder);
        bindings.Action(remove, ViewModel.RemoveFolderCommand, FolderFor);
        var excludeFolder = Gio.SimpleAction.New(ExcludeFolderAction, null);
        bindings.Action(excludeFolder, ViewModel.ExcludeFolderCommand);
        var excludeFile = Gio.SimpleAction.New(ExcludeFileAction, null);
        bindings.Action(excludeFile, ViewModel.ExcludeFileCommand);
        foreach (var action in new[] { show, remove, excludeFolder, excludeFile })
        {
            group.AddAction(action);
        }

        return group;
    }

    private FolderItem? FolderFor(GLib.Variant? parameter) =>
        parameter?.GetString(out _) is { } path ? ViewModel.Folders.FirstOrDefault(folder => folder.Path == path) : null;

    private Gtk.ListBoxRow CreateRow(FolderItem folder)
    {
        var row = new FolderRow(folder, ViewModel, services.KnownFolders, ActionGroup);
        row.ShowSnapshotLines(services.Snapshots.LinesFor(folder.Path));
        shownRows[folder.Path] = row;
        return row.Root;
    }

    private void ShowFolders()
    {
        folderRows.Reconcile(ViewModel.Folders);
        foreach (var gone in shownRows.Keys.Except(folderRows.Keys).ToList())
        {
            shownRows.Remove(gone, out var row);
            row?.Dispose();
        }
    }

    private void ShowSnapshotLines()
    {
        foreach (var (path, row) in shownRows)
        {
            row.ShowSnapshotLines(services.Snapshots.LinesFor(path));
        }
    }

    private void SensitiveWhileBoth(Gtk.Widget widget, ICommand first, ICommand second)
    {
        void Refresh(object? sender, EventArgs args) => widget.SetSensitive(first.CanExecute(null) && second.CanExecute(null));
        first.CanExecuteChanged += Refresh;
        second.CanExecuteChanged += Refresh;
        bindings.OnDispose(() =>
        {
            first.CanExecuteChanged -= Refresh;
            second.CanExecuteChanged -= Refresh;
        });
        Refresh(null, EventArgs.Empty);
    }

    private static void Activated(Bindings bindings, Adw.ActionRow row, Action activated) =>
        bindings.Signal<Adw.ActionRow>(handler => row.OnActivated += handler, handler => row.OnActivated -= handler, (_, _) => activated());

    private static Gtk.Label CentredLabel(string text, string cssClass)
    {
        var label = Gtk.Label.New(text);
        label.AddCssClass(cssClass);
        label.SetWrap(true);
        label.SetJustify(Gtk.Justification.Center);
        return label;
    }

    private static Gtk.Label Wrapped(string? text, int width, params string[] cssClasses)
    {
        var label = Gtk.Label.New(text);
        foreach (var cssClass in cssClasses)
        {
            label.AddCssClass(cssClass);
        }

        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        label.SetMaxWidthChars(width);
        label.SetXalign(0);
        return label;
    }

    private static void Execute(ICommand command, object? argument = null)
    {
        if (command.CanExecute(argument))
        {
            command.Execute(argument);
        }
    }
}
