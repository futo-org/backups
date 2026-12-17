namespace FutoBackups.Linux;

public sealed class MainWindow
{
    private static readonly (string Name, string Title, string Icon)[] Pages =
    [
        ("overview", "Overview", "futo-backups-overview-symbolic"),
        ("folders", "Folders", "folder-symbolic"),
        ("history", "History", "document-open-recent-symbolic"),
        ("settings", "Settings", "emblem-system-symbolic"),
    ];

    private readonly Adw.ApplicationWindow window;

    public MainWindow(Adw.Application application)
    {
        window = Adw.ApplicationWindow.New(application);
        window.Title = "FUTO Backups";
        window.SetDefaultSize(980, 680);
        window.SetSizeRequest(360, 480);

        var stack = Adw.ViewStack.New();
        stack.SetHexpand(true);
        stack.SetVexpand(true);
        foreach (var (name, title, icon) in Pages)
        {
            var placeholder = Adw.StatusPage.New();
            placeholder.SetIconName(icon);
            placeholder.SetTitle(title);
            stack.AddTitled(placeholder, name, title);
        }

        var contentTitle = Adw.WindowTitle.New(Pages[0].Title, string.Empty);
        var contentHeader = Adw.HeaderBar.New();
        contentHeader.SetTitleWidget(contentTitle);
        var content = Adw.ToolbarView.New();
        content.AddTopBar(contentHeader);
        content.SetContent(stack);
        var contentPage = Adw.NavigationPage.New(content, Pages[0].Title);

        var sidebar = Gtk.ListBox.New();
        sidebar.AddCssClass("navigation-sidebar");
        foreach (var (name, title, icon) in Pages)
        {
            sidebar.Append(SidebarRow(name, title, icon));
        }

        var split = Adw.NavigationSplitView.New();
        sidebar.OnRowActivated += (_, e) =>
        {
            var page = Pages[e.Row.GetIndex()];
            stack.SetVisibleChildName(page.Name);
            contentTitle.SetTitle(page.Title);
            contentPage.SetTitle(page.Title);
            split.SetShowContent(true);
        };
        sidebar.SelectRow(sidebar.GetRowAtIndex(0));

        var sidebarHeader = Adw.HeaderBar.New();
        sidebarHeader.SetTitleWidget(Adw.WindowTitle.New("FUTO Backups", string.Empty));
        var sidebarView = Adw.ToolbarView.New();
        sidebarView.AddTopBar(sidebarHeader);
        sidebarView.SetContent(sidebar);

        split.SetMinSidebarWidth(220);
        split.SetSidebar(Adw.NavigationPage.New(sidebarView, "FUTO Backups"));
        split.SetContent(contentPage);
        window.SetContent(split);

        var narrow = Adw.Breakpoint.New(Adw.BreakpointCondition.Parse("max-width: 640sp"));
        narrow.AddSetter(split, "collapsed", new GObject.Value(true));
        window.AddBreakpoint(narrow);
    }

    public void Present() => window.Present();

    private static Gtk.ListBoxRow SidebarRow(string name, string title, string icon)
    {
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        box.Append(Gtk.Image.NewFromIconName(icon));
        box.Append(Gtk.Label.New(title));
        var row = Gtk.ListBoxRow.New();
        row.SetName(name);
        row.SetChild(box);
        return row;
    }
}
