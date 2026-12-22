using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class SpeedTestImageDialog : IDisposable
{
    public const string Name = "speed-test-image-dialog";
    public const string ThemeChoice = "speed-test-image-theme";
    public const string CopyButton = "speed-test-image-copy";
    public const string SaveButton = "speed-test-image-save";

    internal const string DrawingChild = "drawing";
    internal const string ImageChild = "image";

    private const int Width = 640;
    private const int PlaceholderHeight = 240;

    private readonly Bindings bindings = new();
    private readonly SheetHeight height;
    private readonly Gtk.Stack preview;

    internal SpeedTestImageDialog(SpeedTestImageViewModel image)
    {
        Dialog = Adw.Dialog.New();
        Dialog.SetName(Name);
        Dialog.SetContentWidth(Width);
        Dialog.SetTitle(Text.SpeedTestShareTitle);
        A11y.DialogName(Dialog, Text.SpeedTestShareTitle);
        var view = Adw.ToolbarView.New();
        height = new SheetHeight(Dialog, view, Width);

        var error = DialogLayout.Paragraph(null, "error");
        bindings.On(image, nameof(SpeedTestImageViewModel.Error), () =>
        {
            error.SetText(image.Error);
            error.SetVisible(image.HasError);
            A11y.Announce(error, image.Error, Gtk.AccessibleAnnouncementPriority.High);
            height.FitSoon();
        });

        var content = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        content.SetMarginTop(6);
        content.SetMarginEnd(24);
        content.SetMarginBottom(24);
        content.SetMarginStart(24);
        content.Append(preview = Preview(image));
        content.Append(error);
        content.Append(Controls(image));

        view.AddTopBar(Adw.HeaderBar.New());
        view.SetContent(DialogLayout.Scrolling(content));
        Dialog.SetChild(view);
    }

    public Adw.Dialog Dialog { get; }

    internal string? Shown => preview.GetVisibleChildName();

    public static Task ShowAsync(AppServices services, SpeedTestResult result)
    {
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var image = new SpeedTestImageViewModel(services.Model, result, services.Pickers, services.Clipboard);
        var dialog = new SpeedTestImageDialog(image);
        if (!services.Dialogs.Present(dialog.Dialog, () =>
        {
            dialog.Dispose();
            closed.TrySetResult();
        }))
        {
            dialog.Dispose();
            closed.TrySetResult();
            return closed.Task;
        }

        if (services.Host.Window is { } window)
        {
            dialog.height.Follow(window, dialog.bindings);
        }

        _ = Guard.Task(image.DrawAsync());
        return closed.Task;
    }

    public void Dispose()
    {
        height.Stop();
        bindings.Dispose();
    }

    private Gtk.Stack Preview(SpeedTestImageViewModel image)
    {
        var spinner = Spinners.Create(32);
        spinner.SetHalign(Gtk.Align.Center);
        spinner.SetValign(Gtk.Align.Center);
        bindings.Visible(spinner, image, nameof(SpeedTestImageViewModel.IsDrawing), () => image.IsDrawing);
        var drawing = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        drawing.SetSizeRequest(-1, PlaceholderHeight);
        spinner.SetVexpand(true);
        drawing.Append(spinner);

        var picture = Gtk.Picture.New();
        picture.SetCanShrink(true);
        picture.SetContentFit(Gtk.ContentFit.Contain);
        picture.SetAlternativeText(image.Description);
        A11y.Label(picture, image.Description);

        var stack = Gtk.Stack.New();
        stack.SetVhomogeneous(false);
        stack.AddNamed(drawing, DrawingChild);
        stack.AddNamed(picture, ImageChild);
        bindings.Visible(stack, image, nameof(SpeedTestImageViewModel.ShowsPreview), () => image.ShowsPreview);
        bindings.On(image, nameof(SpeedTestImageViewModel.Image), () =>
        {
            if (image.Image is { } png) picture.SetPaintable(Gdk.Texture.NewFromBytes(GLib.Bytes.New(png)));
            stack.SetVisibleChildName(image.HasImage ? ImageChild : DrawingChild);
            height.FitSoon();
        });
        return stack;
    }

    private Gtk.Box Controls(SpeedTestImageViewModel image)
    {
        var theme = Gtk.DropDown.NewFromStrings([.. SpeedTestImageViewModel.ThemeLabels]);
        theme.SetName(ThemeChoice);
        theme.SetHalign(Gtk.Align.Start);
        theme.SetHexpand(true);
        A11y.Label(theme, Text.SpeedTestImageTheme);
        bindings.Selected(theme, image, nameof(SpeedTestImageViewModel.ThemeIndex), () => image.ThemeIndex, index => image.ThemeIndex = index);

        var copy = Gtk.Button.NewWithLabel(image.CopyLabel);
        copy.SetName(CopyButton);
        bindings.On(image, nameof(SpeedTestImageViewModel.CopyLabel), () => Show(copy, image.CopyLabel));
        bindings.Command(copy, image.CopyCommand);

        var save = Gtk.Button.NewWithLabel(image.SaveLabel);
        save.SetName(SaveButton);
        save.AddCssClass("suggested-action");
        bindings.On(image, nameof(SpeedTestImageViewModel.SaveLabel), () => Show(save, image.SaveLabel));
        bindings.Command(save, image.SaveCommand);

        var controls = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        controls.Append(theme);
        controls.Append(copy);
        controls.Append(save);
        return controls;
    }

    private static void Show(Gtk.Button button, string label)
    {
        button.SetLabel(label);
        A11y.Announce(button, label, Gtk.AccessibleAnnouncementPriority.Medium);
    }
}
