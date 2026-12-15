using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class TelemetryPage : IFlowPage
{
    private readonly FormPage scaffold;
    private readonly Gtk.Button proceed;

    public TelemetryPage(FlowContext context)
    {
        var flow = context.Flow;
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        list.Append(Row(Text.FlowTelemetryCollects, LinuxIcons.TelemetryCollects, "accent"));
        list.Append(Row(Text.FlowTelemetryNever, LinuxIcons.TelemetryNever, "success"));

        proceed = FormPage.Pill(Text.CommonContinue, suggested: true);
        var quit = FormPage.Pill(Text.FlowQuit);
        var buttons = FormPage.Row(12, proceed, quit);
        buttons.SetHalign(Gtk.Align.Center);

        var heading = Gtk.Label.NewWithProperties([A11y.Role(Gtk.AccessibleRole.Heading)]);
        heading.SetText(Text.FlowTelemetryTitle);
        heading.AddCssClass("title-1");
        heading.SetWrap(true);
        heading.SetJustify(Gtk.Justification.Center);
        heading.SetMarginBottom(12);
        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 24);
        content.Append(heading);
        content.Append(list);
        content.Append(buttons);
        var status = Adw.StatusPage.New();
        status.SetIconName(LinuxIcons.App);
        status.SetVexpand(true);
        status.SetChild(FormPage.StatusContent(content, 460));

        scaffold = FormPage.Bare(context, FlowView.Telemetry, Text.CommonAppName, status);
        scaffold.Bindings.Command(proceed, flow.ConsentContinueCommand);
        scaffold.Bindings.Command(quit, flow.QuitCommand);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public void Focus() => proceed.GrabFocus();

    public void Dispose() => scaffold.Dispose();

    private static Adw.ActionRow Row(string title, string[] icon, string tint)
    {
        var row = Rows.Action(title);
        row.SetActivatable(false);
        var image = LinuxIcons.Image(icon);
        image.SetIconSize(Gtk.IconSize.Large);
        image.AddCssClass(tint);
        A11y.Hidden(image);
        row.AddPrefix(image);
        return row;
    }
}
