using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class StoragePage : IFlowPage
{
    private readonly FormPage scaffold;
    private readonly S3StorageForm form;

    public StoragePage(FlowContext context)
    {
        scaffold = FormPage.Scrolling(context, FlowView.Storage, Text.StorageS3, Text.StorageS3, Text.S3Intro);
        form = new S3StorageForm(context.Flow.S3Form);
        var primary = FormPage.Pill(Text.S3Check, suggested: true);
        primary.SetHalign(Gtk.Align.End);
        form.BindPrimary(primary);
        scaffold.Form.Append(form.Root);
        scaffold.Form.Append(primary);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public void Focus() => form.Focus();

    public void Dispose()
    {
        form.Dispose();
        scaffold.Dispose();
    }
}
