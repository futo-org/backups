using System.ComponentModel;
using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public interface IFlowPage : IDisposable
{
    string Tag { get; }

    Adw.NavigationPage Page { get; }

    void Focus();
}

public sealed class FlowContext(AppServices services, FlowViewModel flow, StartupFailureViewModel failure, Func<Adw.ToastOverlay> toasts)
{
    public AppServices Services => services;

    public FlowViewModel Flow => flow;

    public StartupFailureViewModel Failure => failure;

    public Func<Adw.ToastOverlay> Toasts => toasts;

    public Gio.Menu Menu { get; } = PrimaryMenu.ForFlow();

    public Func<Adw.NavigationPage?> VisiblePage { get; set; } = () => null;

    public bool IsTop(string tag) => FlowView.Chain(FlowPosition.Of(flow)) is { Count: > 0 } chain && chain[^1] == tag;

    public bool IsVisible(Adw.NavigationPage page) => VisiblePage() == page;

    public void Toast(string title)
    {
        var toast = Adw.Toast.New(title);
        toast.SetUseMarkup(false);
        toasts().AddToast(toast);
    }
}

public sealed class FormPage : IDisposable
{
    private readonly StartupFailureCard failure;

    private FormPage(FlowContext context, string tag, string title, Gtk.Widget content)
    {
        Context = context;
        var header = Adw.HeaderBar.New();
        header.SetShowTitle(false);
        header.PackEnd(PrimaryMenu.Button(context.Menu));
        failure = new StartupFailureCard(context.Failure, 600, context.Services.RetryStart);
        var view = Adw.ToolbarView.New();
        view.SetTopBarStyle(Adw.ToolbarStyle.Flat);
        view.AddTopBar(header);
        view.AddTopBar(failure.Root);
        view.SetContent(content);
        Page = Adw.NavigationPage.New(view, title);
        Page.SetTag(tag);
        Tag = tag;
    }

    public FlowContext Context { get; }

    public string Tag { get; }

    public Adw.NavigationPage Page { get; }

    public Bindings Bindings { get; } = new();

    public Gtk.Box Form { get; private set; } = null!;

    public Gtk.Label Heading { get; private set; } = null!;

    public Gtk.Label Subtitle { get; private set; } = null!;

    public FlowViewModel Flow => Context.Flow;

    public static FormPage Bare(FlowContext context, string tag, string title, Gtk.Widget content) => new(context, tag, title, content);

    public static FormPage Scrolling(FlowContext context, string tag, string title, string? heading = null, string? subtitle = null)
    {
        var form = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        form.SetMarginTop(24);
        form.SetMarginBottom(32);
        form.SetMarginStart(12);
        form.SetMarginEnd(12);
        form.SetValign(Gtk.Align.Start);
        var clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(600);
        clamp.SetTighteningThreshold(400);
        clamp.SetUnit(Adw.LengthUnit.Sp);
        clamp.SetChild(form);
        var scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetVexpand(true);
        scroller.SetChild(clamp);

        var page = new FormPage(context, tag, title, scroller) { Form = form };
        var caption = Gtk.Label.New(null);
        caption.AddCssClass("caption");
        caption.AddCssClass("dim-label");
        caption.SetXalign(0);
        caption.SetVisible(false);
        page.Heading = Gtk.Label.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Heading)]);
        page.Heading.AddCssClass("title-1");
        page.Heading.SetWrap(true);
        page.Heading.SetWrapMode(Pango.WrapMode.WordChar);
        page.Heading.SetXalign(0);
        page.Heading.SetText(heading ?? string.Empty);
        page.Subtitle = Gtk.Label.New(subtitle);
        page.Subtitle.AddCssClass("dim-label");
        page.Subtitle.SetWrap(true);
        page.Subtitle.SetXalign(0);
        page.Subtitle.SetVisible(subtitle is not null);
        var header = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
        header.Append(caption);
        header.Append(page.Heading);
        header.Append(page.Subtitle);
        form.Append(header);
        page.WhenTop(() =>
        {
            caption.SetVisible(context.Flow.ShowsStepIndicator);
            caption.SetText(StepCaption(context.Flow));
        });
        return page;
    }

    public static string StepCaption(FlowViewModel flow) =>
        flow.Steps.FirstOrDefault(step => step.IsCurrent) is { } current
            ? string.Format(CultureInfo.CurrentCulture, Text.FlowStepCaption, current.Number, flow.Steps.Count)
            : string.Empty;

    public static Adw.Clamp StatusContent(Gtk.Widget content, int maximumSize)
    {
        var wrapper = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        wrapper.Append(content);
        var clamp = Adw.Clamp.New();
        clamp.SetMaximumSize(maximumSize);
        clamp.SetChild(wrapper);
        return clamp;
    }

    public static Gtk.Button Pill(string label, bool suggested = false)
    {
        var button = Wrapping(Gtk.Button.NewWithLabel(label));
        button.AddCssClass("pill");
        if (suggested)
        {
            button.AddCssClass("suggested-action");
        }

        button.SetHalign(Gtk.Align.Start);
        return button;
    }

    public static Gtk.Button Wrapping(Gtk.Button button)
    {
        if (button.GetChild() is Gtk.Label label)
        {
            label.SetWrap(true);
            label.SetNaturalWrapMode(Gtk.NaturalWrapMode.None);
            label.SetJustify(Gtk.Justification.Center);
        }

        return button;
    }

    public static Gtk.Box Row(int spacing, params Gtk.Widget[] children)
    {
        var row = Gtk.Box.New(Gtk.Orientation.Horizontal, spacing);
        foreach (var child in children)
        {
            row.Append(child);
        }

        return row;
    }

    public static Gtk.Widget Spinner(Bindings bindings, CommunityToolkit.Mvvm.Input.IAsyncRelayCommand command)
    {
        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        bindings.Running(spinner, command);
        return spinner;
    }

    public void WhenTop(Action apply)
    {
        void Apply()
        {
            if (Context.IsTop(Tag))
            {
                apply();
            }
        }

        Apply();
        Bindings.OnAny(Context.Flow, Apply);
    }

    public Gtk.Label Error(INotifyPropertyChanged source, string[] names, Func<string?> text)
    {
        var label = Gtk.Label.New(null);
        label.AddCssClass("error");
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        label.SetSelectable(true);
        label.SetXalign(0);
        string? shown = null;
        Bindings.On(source, names, () =>
        {
            var now = text();
            label.SetText(now ?? string.Empty);
            label.SetVisible(!string.IsNullOrEmpty(now));
            if (!string.IsNullOrEmpty(now) && now != shown)
            {
                A11y.Announce(label, now, Gtk.AccessibleAnnouncementPriority.High);
            }

            shown = now;
        });
        return label;
    }

    public bool FocusRetry() => failure.FocusRetry();

    public void Dispose()
    {
        Bindings.Dispose();
        failure.Dispose();
    }
}
