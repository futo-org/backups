using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Pages;

public sealed class FolderRow : IDisposable
{
    public const string ShowFolderAction = "show-folder";
    public const string RemoveFolderAction = "remove-folder";

    private const int LineIconSize = 16;
    private const int LineSpacing = 6;

    private readonly Bindings bindings = new();
    private readonly Gtk.Label name;
    private readonly Gtk.Label path;
    private readonly Gtk.Button show;
    private readonly Gtk.Button remove;
    private readonly Gtk.PopoverMenu menu;
    private readonly string home;
    private IReadOnlyList<SnapshotLine> snapshotLines = [];

    public FolderRow(FolderItem folder, FoldersViewModel folders, LinuxKnownFolders known, string actionGroup)
    {
        Item = folder;
        home = known.Home;
        var icon = Gtk.Image.NewFromGicon(LinuxIcons.ForFolder(folder.Path, known.Home, known.Directories));
        icon.SetPixelSize(32);
        icon.SetValign(Gtk.Align.Center);
        A11y.Hidden(icon);

        name = Gtk.Label.New(null);
        name.AddCssClass("heading");
        name.SetXalign(0);
        name.SetEllipsize(Pango.EllipsizeMode.End);
        path = Gtk.Label.New(null);
        path.AddCssClass("caption");
        path.AddCssClass("dim-label");
        path.SetXalign(0);
        path.SetEllipsize(Pango.EllipsizeMode.Middle);
        SnapshotStatus = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        SnapshotStatus.SetVisible(false);
        var text = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        text.SetHexpand(true);
        text.SetValign(Gtk.Align.Center);
        text.Append(name);
        text.Append(path);
        text.Append(SnapshotStatus);

        show = Button(LinuxIcons.OpenFolder, Text.CommonShowInFileExplorer);
        bindings.Command(show, folders.ShowInExplorerCommand, () => Item);
        remove = Button(LinuxIcons.Remove, Text.FoldersStopBackingUp);
        bindings.Command(remove, folders.RemoveFolderCommand, () => Item);
        var buttons = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        buttons.SetValign(Gtk.Align.Center);
        buttons.Append(show);
        buttons.Append(remove);

        var content = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        content.Append(icon);
        content.Append(text);
        content.Append(buttons);
        Root = Gtk.ListBoxRow.New();
        Root.SetActivatable(false);
        Root.SetSelectable(false);
        Root.AddCssClass("folder-row");
        Root.SetChild(content);

        menu = Gtk.PopoverMenu.NewFromModel(ContextMenu(folder.Path, actionGroup));
        menu.SetHasArrow(false);
        menu.SetParent(Root);
        OpenMenuOn(Root);
        Update(folder);
    }

    public Gtk.ListBoxRow Root { get; }

    public Gtk.Box SnapshotStatus { get; }

    public FolderItem Item { get; private set; }

    public void Update(FolderItem folder)
    {
        Item = folder;
        var abbreviated = Format.AbbreviatedPath(folder.Path, home, PathStyle.Unix);
        name.SetText(folder.Name);
        path.SetText(abbreviated);
        Root.SetTooltipText(folder.Path);
        Root.SetName("folder:" + folder.Name);
        show.SetName("show:" + folder.Name);
        remove.SetName("remove:" + folder.Name);
        A11y.Label(Root, folder.Name);
        Describe();
        A11y.Label(show, folder.RevealLabel);
        A11y.Label(remove, folder.RemoveLabel);
    }

    public void ShowSnapshotLines(IReadOnlyList<SnapshotLine> lines)
    {
        if (lines.SequenceEqual(snapshotLines)) return;
        snapshotLines = lines;
        while (SnapshotStatus.GetFirstChild() is { } child)
        {
            SnapshotStatus.Remove(child);
        }

        foreach (var line in lines)
        {
            SnapshotStatus.Append(Line(line));
        }

        SnapshotStatus.SetVisible(lines.Count > 0);
        Describe();
    }

    public void OpenMenu()
    {
        menu.SetPointingTo(new Gdk.Rectangle { X = 0, Y = 0, Width = Root.GetWidth(), Height = Root.GetHeight() });
        menu.Popup();
    }

    public void Dispose()
    {
        bindings.Dispose();
        menu.Popdown();
        menu.Unparent();
    }

    private static Gtk.Box Line(SnapshotLine line)
    {
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, LineSpacing);
        var css = line.Kind == SnapshotLineKind.Skipped ? "warning" : "dim-label";
        if (line.HasIcon)
        {
            var icon = LinuxIcons.Image(line.Kind switch
            {
                SnapshotLineKind.Snapshot => LinuxIcons.ReadFromSnapshot,
                SnapshotLineKind.Live => LinuxIcons.ReadLive,
                _ => LinuxIcons.NotBackedUp,
            }, LineIconSize);
            icon.SetValign(Gtk.Align.Start);
            icon.AddCssClass(css);
            A11y.Hidden(icon);
            box.Append(icon);
        }

        var text = Gtk.Label.New(line.Text);
        text.AddCssClass("caption");
        text.AddCssClass(css);
        text.SetXalign(0);
        if (!line.HasIcon)
        {
            text.SetMarginStart(LineIconSize + LineSpacing);
        }

        text.SetWrap(true);
        text.SetWrapMode(Pango.WrapMode.WordChar);
        text.SetHexpand(true);
        box.Append(text);
        return box;
    }

    private void Describe() =>
        A11y.Description(Root, string.Join("\n", [Format.AbbreviatedPath(Item.Path, home, PathStyle.Unix), .. snapshotLines.Select(line => line.Text)]));

    private static Gtk.Button Button(string[] icon, string tooltip)
    {
        var button = Gtk.Button.NewFromIconName(icon[0]);
        button.AddCssClass("flat");
        button.SetValign(Gtk.Align.Center);
        button.SetTooltipText(tooltip);
        return button;
    }

    private static Gio.Menu ContextMenu(string folder, string actionGroup)
    {
        var target = GLib.Variant.NewString(folder);
        var show = Gio.MenuItem.New(Text.CommonShowInFileExplorer, null);
        show.SetActionAndTargetValue($"{actionGroup}.{ShowFolderAction}", target);
        var remove = Gio.MenuItem.New(Text.CommonRemove, null);
        remove.SetActionAndTargetValue($"{actionGroup}.{RemoveFolderAction}", target);
        var model = Gio.Menu.New();
        model.AppendItem(show);
        model.AppendItem(remove);
        return model;
    }

    private void OpenMenuOn(Gtk.Widget row)
    {
        var click = Gtk.GestureClick.New();
        click.SetButton(Gdk.Constants.BUTTON_SECONDARY);
        bindings.Signal<Gtk.GestureClick, Gtk.GestureClick.PressedSignalArgs>(handler => click.OnPressed += handler, handler => click.OnPressed -= handler, (_, args) => PointMenuAt(args.X, args.Y));
        row.AddController(click);

        var press = Gtk.GestureLongPress.New();
        press.SetTouchOnly(true);
        bindings.Signal<Gtk.GestureLongPress, Gtk.GestureLongPress.PressedSignalArgs>(handler => press.OnPressed += handler, handler => press.OnPressed -= handler, (_, args) => PointMenuAt(args.X, args.Y));
        row.AddController(press);

        var keys = Gtk.EventControllerKey.New();
        bool KeyPressed(Gtk.EventControllerKey sender, Gtk.EventControllerKey.KeyPressedSignalArgs args)
        {
            var shifted = args.State.HasFlag(Gdk.ModifierType.ShiftMask);
            if (args.Keyval != Gdk.Constants.KEY_Menu && !(args.Keyval == Gdk.Constants.KEY_F10 && shifted)) return false;
            OpenMenu();
            return true;
        }

        bindings.Signal<Gtk.EventControllerKey, Gtk.EventControllerKey.KeyPressedSignalArgs, bool>(handler => keys.OnKeyPressed += handler, handler => keys.OnKeyPressed -= handler, KeyPressed, false);
        row.AddController(keys);
    }

    private void PointMenuAt(double x, double y)
    {
        menu.SetPointingTo(new Gdk.Rectangle { X = (int)x, Y = (int)y, Width = 1, Height = 1 });
        menu.Popup();
    }
}
