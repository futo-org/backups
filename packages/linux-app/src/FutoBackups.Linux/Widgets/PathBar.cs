using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public sealed record PathSegment(string Title, bool HasSeparator, bool IsCurrent, Crumb Crumb);

public sealed class PathBar : IDisposable
{
    private readonly SnapshotBrowserViewModel browser;
    private readonly Bindings bindings = new();
    private readonly Gtk.ScrolledWindow scroller;
    private readonly Gtk.Box crumbs;
    private Bindings crumbBindings = new();

    public PathBar(SnapshotBrowserViewModel browser)
    {
        this.browser = browser;
        var back = Gtk.Button.NewFromIconName(LinuxIcons.Back[0]);
        back.AddCssClass("flat");
        back.SetValign(Gtk.Align.Center);
        back.SetTooltipText(Text.CommonBack);
        A11y.Label(back, Text.CommonBack);
        bindings.Command(back, browser.BackCommand);
        crumbs = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        scroller = Gtk.ScrolledWindow.New();
        scroller.SetHexpand(true);
        scroller.SetPolicy(Gtk.PolicyType.External, Gtk.PolicyType.Never);
        scroller.SetChild(crumbs);
        Root = Gtk.Box.New(Gtk.Orientation.Horizontal, 4);
        Root.Append(back);
        Root.Append(scroller);
        var position = scroller.GetHadjustment();
        bindings.Notify(position, "upper", ScrollToEnd);
        bindings.Notify(position, "page-size", ScrollToEnd);
        bindings.On(browser, nameof(SnapshotBrowserViewModel.Crumbs), Rebuild);
    }

    public Gtk.Box Root { get; }

    public static IReadOnlyList<PathSegment> Segments(IReadOnlyList<Crumb> crumbs) =>
        [.. crumbs.Select((crumb, index) => new PathSegment(crumb.Title, crumb.ShowsSeparator, index == crumbs.Count - 1, crumb))];

    public void Dispose()
    {
        crumbBindings.Dispose();
        bindings.Dispose();
    }

    private void Rebuild()
    {
        crumbBindings.Dispose();
        crumbBindings = new Bindings();
        while (crumbs.GetFirstChild() is { } child)
        {
            crumbs.Remove(child);
        }

        foreach (var segment in Segments(browser.Crumbs))
        {
            if (segment.HasSeparator)
            {
                var separator = LinuxIcons.Image(LinuxIcons.Next, 12);
                separator.AddCssClass("dim-label");
                A11y.Hidden(separator);
                crumbs.Append(separator);
            }

            crumbs.Append(segment.IsCurrent ? Current(segment.Title) : Link(segment));
        }

        GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT_IDLE, Guard.Source(() =>
        {
            ScrollToEnd();
            return false;
        }));
    }

    private static Gtk.Label Current(string title)
    {
        var label = Gtk.Label.New(title);
        label.AddCssClass("heading");
        label.SetEllipsize(Pango.EllipsizeMode.Middle);
        label.SetMaxWidthChars(32);
        label.SetMarginStart(8);
        label.SetMarginEnd(8);
        return label;
    }

    private Gtk.Button Link(PathSegment segment)
    {
        var label = Gtk.Label.New(segment.Title);
        label.SetEllipsize(Pango.EllipsizeMode.Middle);
        label.SetMaxWidthChars(24);
        var button = Gtk.Button.New();
        button.AddCssClass("flat");
        button.SetChild(label);
        button.SetTooltipText(segment.Title);
        crumbBindings.Command(button, segment.Crumb.OpenCommand);
        return button;
    }

    private void ScrollToEnd()
    {
        var position = scroller.GetHadjustment();
        position.SetValue(position.GetUpper() - position.GetPageSize());
    }
}
