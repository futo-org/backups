using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class ConfirmKeyPage : IFlowPage
{
    private readonly FormPage scaffold;
    private readonly KeyEntry entry;

    public ConfirmKeyPage(FlowContext context)
    {
        var flow = context.Flow;
        scaffold = FormPage.Scrolling(context, FlowView.Confirm, Text.CommonConfirm, Text.FlowConfirmKeyTitle, Text.FlowConfirmKeySubtitle);
        var bindings = scaffold.Bindings;
        entry = new KeyEntry(
            () => flow.ConfirmDraft,
            value => flow.ConfirmDraft = value,
            () => flow.ConfirmHint,
            () => flow.IsConfirmMismatch,
            flow.ConfirmKeyCommand,
            flow,
            [nameof(FlowViewModel.ConfirmDraft), nameof(FlowViewModel.ConfirmHint), nameof(FlowViewModel.IsConfirmMismatch)]);
        var mismatch = scaffold.Error(flow, [nameof(FlowViewModel.IsConfirmMismatch)], () => flow.IsConfirmMismatch ? Text.KeyMismatch : null);
        var confirm = FormPage.Pill(Text.CommonConfirm, suggested: true);
        bindings.Command(confirm, flow.ConfirmKeyCommand);
        var again = FormPage.Wrapping(Gtk.Button.NewWithLabel(Text.FlowViewKeyAgain));
        again.AddCssClass("flat");
        again.SetHalign(Gtk.Align.Start);
        bindings.Command(again, flow.ViewKeyAgainCommand);

        var form = scaffold.Form;
        form.Append(entry.Root);
        form.Append(mismatch);
        form.Append(confirm);
        form.Append(again);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public void Focus() => entry.Focus();

    public void Dispose()
    {
        entry.Dispose();
        scaffold.Dispose();
    }
}
