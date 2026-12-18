using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class S3StorageDialog : IDisposable
{
    public const string Name = "s3-storage-dialog";

    private const int Width = 520;
    private const int MinimumWidth = 360;
    private const int MinimumHeight = 200;

    private readonly Bindings bindings = new();
    private readonly S3StorageFormViewModel storage;
    private readonly S3StorageForm form;
    private readonly SheetHeight height;

    private S3StorageDialog(AppServices services)
    {
        Dialog = Adw.Dialog.New();
        Dialog.SetName(Name);
        Dialog.SetContentWidth(Width);
        Dialog.SetSizeRequest(MinimumWidth, MinimumHeight);
        Dialog.SetCanClose(false);
        A11y.DialogName(Dialog, Text.StorageS3);

        storage = new S3StorageFormViewModel(services.Model, Text.CommonCancel, Text.CommonSave, Close, Dialog.ForceClose);
        form = new S3StorageForm(storage);

        var cancel = DialogLayout.HeaderButton(storage.CancelText);
        var primary = DialogLayout.HeaderButton(Text.S3Check, "suggested-action");
        var title = Adw.WindowTitle.New(Text.StorageS3, string.Empty);
        var header = DialogLayout.Header(title, cancel, primary);
        var heading = DialogLayout.Heading(Text.StorageS3);

        var content = DialogLayout.Content();
        content.Append(heading);
        content.Append(DialogLayout.Paragraph(Text.S3Intro, "dim-label"));
        content.Append(form.Root);

        var view = Adw.ToolbarView.New();
        view.AddTopBar(header);
        view.SetContent(DialogLayout.Scrolling(content));
        Dialog.SetChild(view);
        height = new SheetHeight(Dialog, view, Width);

        bindings.Command(cancel, storage.CancelCommand, extra: () => storage.IsIdle, extraSource: storage, extraNames: [nameof(S3StorageFormViewModel.IsIdle)]);
        form.BindPrimary(primary);
        DialogLayout.CloseAttempted(bindings, Dialog, Close);
        DialogLayout.WhenNarrow(Dialog, bindings, narrow =>
        {
            title.SetVisible(!narrow);
            heading.SetVisible(narrow);
            height.FitSoon();
        });
        bindings.OnAny(storage, height.FitSoon);
        bindings.On(storage, nameof(S3StorageFormViewModel.IsIdle), () => DialogLayout.KeepFocusInside(Dialog, cancel, primary));
    }

    public Adw.Dialog Dialog { get; }

    public static Task ShowAsync(AppServices services)
    {
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var dialog = new S3StorageDialog(services);
        if (!services.Dialogs.Present(dialog.Dialog, () =>
        {
            dialog.Dispose();
            closed.TrySetResult();
        }))
        {
            dialog.Dispose();
            closed.TrySetResult();
        }
        else
        {
            if (services.Host.Window is { } window)
            {
                dialog.height.Follow(window, dialog.bindings);
            }

            dialog.form.Focus();
        }

        return closed.Task;
    }

    public void Dispose()
    {
        height.Stop();
        form.Dispose();
        bindings.Dispose();
    }

    private void Close()
    {
        if (storage.IsIdle)
        {
            Dialog.ForceClose();
        }
    }
}
