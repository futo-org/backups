using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class LaunchingPage : IFlowPage
{
    private readonly FormPage scaffold;

    public LaunchingPage(FlowContext context)
    {
        var icon = Gtk.Image.NewFromIconName(LinuxIcons.App);
        icon.SetPixelSize(72);
        A11y.Hidden(icon);
        var spinner = Spinners.Create(20, Text.CommonLoading);
        spinner.SetHalign(Gtk.Align.Center);
        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        content.SetHalign(Gtk.Align.Center);
        content.SetValign(Gtk.Align.Center);
        content.SetVexpand(true);
        content.Append(icon);
        content.Append(spinner);
        scaffold = FormPage.Bare(context, FlowView.Launching, Text.CommonAppName, content);
        var flow = context.Flow;
        scaffold.Bindings.Visible(spinner, flow, nameof(FlowViewModel.IsLaunching), () => flow.IsLaunching);
        scaffold.Bindings.On(context.Failure, [nameof(StartupFailureViewModel.HasFailure), nameof(StartupFailureViewModel.CanRetry)], () =>
        {
            if (context.Failure.HasFailure && context.IsVisible(scaffold.Page))
            {
                GLib.Functions.IdleAdd(GLib.Constants.PRIORITY_DEFAULT, Guard.Source(() =>
                {
                    scaffold.FocusRetry();
                    return false;
                }));
            }
        });
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public void Focus() => scaffold.FocusRetry();

    public void Dispose() => scaffold.Dispose();
}
