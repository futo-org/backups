using FutoBackups.Core.Strings;

namespace FutoBackups.Linux;

public static class PrimaryMenu
{
    public static Gio.Menu ForMain()
    {
        var items = Gio.Menu.New();
        items.Append(Text.AppleDevicesTitle, "app.apple-devices");
        items.Append(Text.SettingsTitle, "app.preferences");
        items.Append(Text.CommonKeyboardShortcuts, "app.shortcuts");
        items.Append(Text.CommonAppHelp, "app.help");
        items.Append(Text.CommonAboutApp, "app.about");
        return WithQuit(items);
    }

    public static Gio.Menu ForFlow()
    {
        var items = Gio.Menu.New();
        items.Append(Text.AppleDevicesTitle, "app.apple-devices");
        items.Append(Text.CommonAppHelp, "app.help");
        items.Append(Text.CommonAboutApp, "app.about");
        return WithQuit(items);
    }

    public static Gtk.MenuButton Button(Gio.Menu menu)
    {
        var button = Gtk.MenuButton.New();
        button.SetIconName(LinuxIcons.PrimaryMenu[0]);
        button.SetPrimary(true);
        button.SetMenuModel(menu);
        button.SetTooltipText(Text.CommonMainMenu);
        Binding.A11y.Label(button, Text.CommonMainMenu);
        return button;
    }

    private static Gio.Menu WithQuit(Gio.Menu items)
    {
        var quit = Gio.Menu.New();
        quit.Append(Text.FlowQuit, "app.quit");
        var menu = Gio.Menu.New();
        menu.AppendSection(null, items);
        menu.AppendSection(null, quit);
        return menu;
    }
}
