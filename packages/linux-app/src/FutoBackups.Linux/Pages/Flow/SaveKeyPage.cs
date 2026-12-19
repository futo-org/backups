using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class SaveKeyPage : IFlowPage
{
    private readonly FormPage scaffold;
    private readonly RecoveryKeyCard card;
    private readonly Gtk.CheckButton savedCheck;

    public SaveKeyPage(FlowContext context)
    {
        var services = context.Services;
        var flow = context.Flow;
        scaffold = FormPage.Scrolling(context, FlowView.Save, Text.FlowStepSaveKey, Text.FlowSaveKeyTitle, Text.FlowSaveKeySubtitle);
        var bindings = scaffold.Bindings;
        CardViewModel = new RecoveryKeyCardViewModel(services.Clipboard, services.Pickers, services.KeyFiles, services.KeyPrinter) { Key = flow.SaveKey };
        card = new RecoveryKeyCard(CardViewModel, context.Toasts);
        bindings.On(flow, nameof(FlowViewModel.SaveKey), () => CardViewModel.Key = flow.SaveKey);
        bindings.Visible(card.Root, flow, nameof(FlowViewModel.HasSaveKeyError), () => !flow.HasSaveKeyError);

        var keyError = scaffold.Error(flow, [nameof(FlowViewModel.SaveKeyError), nameof(FlowViewModel.HasSaveKeyError)], () => flow.SaveKeyError);
        var retry = FormPage.Pill(Text.CommonTryAgain);
        bindings.Command(retry, flow.RetrySaveKeyCommand);
        bindings.Visible(retry, flow, nameof(FlowViewModel.HasSaveKeyError), () => flow.HasSaveKeyError);

        var savedLabel = Gtk.Label.New(Text.FlowSavedKeyCheck);
        savedLabel.SetWrap(true);
        savedLabel.SetXalign(0);
        savedCheck = Gtk.CheckButton.New();
        savedCheck.SetChild(savedLabel);
        bindings.Check(savedCheck, flow, nameof(FlowViewModel.Saved), () => flow.Saved, value => flow.Saved = value);

        var proceed = FormPage.Pill(Text.CommonContinue, suggested: true);
        bindings.Command(proceed, flow.SaveContinueCommand);

        var existing = FormPage.Wrapping(Gtk.Button.NewWithLabel(Text.FlowAlreadyHaveKey));
        existing.AddCssClass("flat");
        bindings.Command(existing, flow.ExistingKeyCommand);
        bindings.On(flow.Model, [nameof(AppModel.Config), nameof(AppModel.HasMasterKey)], () => existing.SetVisible(flow.Model.CanImportRecoveryKey));
        var existingRow = FormPage.Row(8, existing, FormPage.Spinner(bindings, flow.ExistingKeyCommand));

        var error = scaffold.Error(flow, [nameof(FlowViewModel.SaveError), nameof(FlowViewModel.HasSaveError)], () => flow.SaveError);

        var form = scaffold.Form;
        form.Append(card.Root);
        form.Append(keyError);
        form.Append(retry);
        form.Append(savedCheck);
        form.Append(proceed);
        form.Append(existingRow);
        form.Append(error);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public RecoveryKeyCardViewModel CardViewModel { get; }

    public bool Compact
    {
        get => card.Compact;
        set => card.Compact = value;
    }

    public void Focus() => savedCheck.GrabFocus();

    public void Dispose()
    {
        card.Dispose();
        scaffold.Dispose();
    }
}
