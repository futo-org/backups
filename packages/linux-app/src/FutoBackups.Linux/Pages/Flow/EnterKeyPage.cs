using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class EnterKeyPage : IFlowPage
{
    private readonly FormPage scaffold;
    private readonly KeyEntry entry;

    public EnterKeyPage(FlowContext context)
    {
        var flow = context.Flow;
        scaffold = FormPage.Scrolling(context, FlowView.Entry, flow.EntryTitle, flow.EntryTitle, flow.EntrySubtitle);
        var bindings = scaffold.Bindings;
        entry = new KeyEntry(
            () => flow.EntryDraft,
            value => flow.EntryDraft = value,
            () => flow.EntryHint,
            () => flow.HasEntryError,
            flow.EnterKeyCommand,
            flow,
            [nameof(FlowViewModel.EntryDraft), nameof(FlowViewModel.EntryHint), nameof(FlowViewModel.HasEntryError)]);
        var error = scaffold.Error(flow, [nameof(FlowViewModel.EntryError), nameof(FlowViewModel.HasEntryError)], () => flow.EntryError);
        var action = FormPage.Pill(flow.EntryActionLabel, suggested: true);
        bindings.Command(action, flow.EnterKeyCommand);
        var actions = FormPage.Row(8, action, FormPage.Spinner(bindings, flow.EnterKeyCommand));
        scaffold.WhenTop(() =>
        {
            scaffold.Page.SetTitle(flow.EntryTitle);
            scaffold.Heading.SetText(flow.EntryTitle);
            scaffold.Subtitle.SetText(flow.EntrySubtitle);
            action.SetLabel(flow.EntryActionLabel);
        });

        var form = scaffold.Form;
        form.Append(entry.Root);
        form.Append(error);
        form.Append(actions);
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
