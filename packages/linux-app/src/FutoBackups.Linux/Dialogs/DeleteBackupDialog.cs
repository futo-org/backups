using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages.Flow;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Dialogs;

public sealed class DeleteBackupDialog : IDisposable
{
    public const string Name = "delete-backup-dialog";
    public const string ConfirmationLink = "delete-confirmation-link";
    public const string UnderstoodCheck = "delete-understood";

    private const int Width = 500;
    private const int MinimumWidth = 360;
    private const int MinimumHeight = 200;

    private readonly Bindings bindings = new();
    private readonly DeleteBackupViewModel delete;
    private readonly SheetHeight height;
    private readonly HashSet<Uri> unopenedLinks = [];

    private DeleteBackupDialog(LinuxPlatform platform, DeleteBackupViewModel delete)
    {
        this.delete = delete;
        Dialog = Adw.Dialog.New();
        Dialog.SetName(Name);
        Dialog.SetContentWidth(Width);
        Dialog.SetSizeRequest(MinimumWidth, MinimumHeight);
        Dialog.SetCanClose(false);
        A11y.DialogName(Dialog, delete.Title ?? Text.SettingsDeleteBackupTitle);

        var title = Adw.WindowTitle.New(string.Empty, string.Empty);
        var close = DialogLayout.HeaderButton(delete.CloseText);
        var primary = DialogLayout.HeaderButton(delete.PrimaryText, "destructive-action");
        var header = DialogLayout.Header(title, close, primary);

        var secondary = FormPage.Pill(delete.SecondaryText);
        secondary.SetHalign(Gtk.Align.Center);
        var heading = DialogLayout.Heading(null);
        var content = DialogLayout.Content();
        content.Append(heading);
        content.Append(Intro());
        content.Append(Progress());
        content.Append(Clearing());
        content.Append(Confirming());
        content.Append(NotOpened(platform));
        content.Append(Message());
        content.Append(Others());
        content.Append(Detail());
        content.Append(secondary);

        var view = Adw.ToolbarView.New();
        view.AddTopBar(header);
        view.SetContent(DialogLayout.Scrolling(content));
        Dialog.SetChild(view);
        height = new SheetHeight(Dialog, view, Width);

        var narrow = false;
        void ShowTitle()
        {
            title.SetTitle(delete.Title ?? string.Empty);
            title.SetVisible(!narrow);
            heading.SetText(delete.Title ?? string.Empty);
            heading.SetVisible(narrow && delete.Title is { Length: > 0 });
        }

        bindings.On(delete, nameof(DeleteBackupViewModel.Title), ShowTitle);
        DialogLayout.WhenNarrow(Dialog, bindings, applied =>
        {
            narrow = applied;
            ShowTitle();
            height.FitSoon();
        });
        bindings.On(delete, nameof(DeleteBackupViewModel.CloseText), () => DialogLayout.ShowLabel(close, delete.CloseText));
        bindings.On(delete, nameof(DeleteBackupViewModel.PrimaryText), () => DialogLayout.ShowLabel(primary, delete.PrimaryText));
        bindings.On(delete, nameof(DeleteBackupViewModel.SecondaryText), () => DialogLayout.ShowLabel(secondary, delete.SecondaryText));
        bindings.Command(primary, delete.PrimaryCommand, extra: () => delete.CanUsePrimary, extraSource: delete, extraNames: [nameof(DeleteBackupViewModel.CanUsePrimary)]);
        bindings.Command(secondary, delete.SecondaryCommand, extra: () => !delete.Model.IsResetting, extraSource: delete.Model, extraNames: [nameof(AppModel.IsResetting)]);
        bindings.Sensitive(close, delete.Model, nameof(AppModel.IsResetting), () => !delete.Model.IsResetting);
        bindings.Clicked(close, Close);
        DialogLayout.CloseAttempted(bindings, Dialog, Close);
        bindings.On(delete, nameof(DeleteBackupViewModel.IsFinished), () =>
        {
            if (delete.IsFinished)
            {
                Dialog.ForceClose();
            }
        });
        bindings.OnAny(delete, () =>
        {
            height.FitSoon();
            DialogLayout.KeepFocusInside(Dialog, close, secondary, primary);
        });
    }

    public Adw.Dialog Dialog { get; }

    public static Task ShowAsync(AppServices services, BackupDestination destination = BackupDestination.Futo)
    {
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var delete = new DeleteBackupViewModel(services.Model, new Reopening(services.Platform), destination);
        var dialog = new DeleteBackupDialog(services.Platform, delete);
        void Closed()
        {
            dialog.Dispose();
            services.Model.DismissBackupDeletion();
            delete.Dispose();
            closed.TrySetResult();
        }

        if (!services.Dialogs.Present(dialog.Dialog, Closed))
        {
            dialog.Dispose();
            delete.Dispose();
            closed.TrySetResult();
        }
        else if (services.Host.Window is { } window)
        {
            dialog.height.Follow(window, dialog.bindings);
        }

        return closed.Task;
    }

    public static bool Closes(DeleteBackupViewModel delete) => delete.CloseText.Length > 0 && !delete.Model.IsResetting;

    public static bool IsClearing(DeleteBackupViewModel delete) => delete.Model.IsResetting && !delete.ShowsProgress && !delete.IsFinished;

    public void Dispose()
    {
        height.Stop();
        bindings.Dispose();
    }

    private void Close()
    {
        if (!Closes(delete)) return;
        delete.Close();
        Dialog.ForceClose();
    }

    private Gtk.Box Section(string property, Func<bool> visible)
    {
        var section = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        bindings.Visible(section, delete, property, visible);
        return section;
    }

    private Gtk.Box Intro()
    {
        var intro = Section(nameof(DeleteBackupViewModel.IsIntroducing), () => delete.IsIntroducing);
        var explanation = DialogLayout.Paragraph(null);
        bindings.Text(explanation, delete, nameof(DeleteBackupViewModel.Explanation), () => delete.Explanation);
        var understood = DialogLayout.CheckRow(delete.UnderstoodText, UnderstoodCheck, out var check);
        bindings.Check(check, delete, nameof(DeleteBackupViewModel.Understood), () => delete.Understood, value => delete.Understood = value);
        var browserOpens = DialogLayout.Paragraph(Text.SettingsDeleteBackupBrowserOpens);
        browserOpens.SetVisible(delete.ShowsBrowserNote);
        intro.Append(explanation);
        intro.Append(browserOpens);
        intro.Append(understood);
        return intro;
    }

    private Gtk.Box Progress()
    {
        var progress = Section(nameof(DeleteBackupViewModel.ShowsProgress), () => delete.ShowsProgress);
        var label = DialogLayout.Paragraph(null);
        var working = DialogLayout.Working(label, 16);
        bindings.On(delete, nameof(DeleteBackupViewModel.ProgressText), () =>
        {
            label.SetText(delete.ProgressText ?? string.Empty);
            if (delete.ProgressText is { } text)
            {
                A11y.Announce(label, text, Gtk.AccessibleAnnouncementPriority.Medium);
            }
        });
        progress.Append(working);
        return progress;
    }

    private Gtk.Box Clearing()
    {
        var clearing = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        var label = DialogLayout.Paragraph(Text.SettingsUnlinking);
        clearing.Append(DialogLayout.Working(label, 16));
        clearing.SetVisible(false);
        void Refresh()
        {
            var appeared = IsClearing(delete) && !clearing.GetVisible();
            clearing.SetVisible(IsClearing(delete));
            if (appeared)
            {
                A11y.Announce(label, Text.SettingsUnlinking, Gtk.AccessibleAnnouncementPriority.Medium);
            }
        }

        bindings.On(delete.Model, nameof(AppModel.IsResetting), Refresh);
        bindings.On(delete, [nameof(DeleteBackupViewModel.ShowsProgress), nameof(DeleteBackupViewModel.IsFinished)], Refresh);
        return clearing;
    }

    private Gtk.Box NotOpened(LinuxPlatform platform)
    {
        var section = Gtk.Box.New(Gtk.Orientation.Vertical, 6);
        var message = DialogLayout.Paragraph(Text.SettingsDeleteBackupNotOpened, "error");
        var link = DialogLayout.Paragraph(null, "dim-label");
        link.SetName(ConfirmationLink);
        link.SetWrapMode(Pango.WrapMode.Char);
        link.SetSelectable(true);
        section.Append(message);
        section.Append(link);
        section.SetVisible(false);
        void Refresh()
        {
            var url = delete.Model.BackupDeletion is BackupDeletionState.ConfirmingInBrowser confirming ? confirming.Url : null;
            var shown = url is not null && unopenedLinks.Contains(url);
            var appeared = shown && !section.GetVisible();
            link.SetText(url?.AbsoluteUri ?? string.Empty);
            section.SetVisible(shown);
            if (appeared)
            {
                A11y.Announce(message, Text.SettingsDeleteBackupNotOpened, Gtk.AccessibleAnnouncementPriority.High);
            }
        }

        void LinkOpened(Uri url, bool opened)
        {
            if (opened)
            {
                unopenedLinks.Remove(url);
            }
            else
            {
                unopenedLinks.Add(url);
            }

            Refresh();
        }

        platform.Launches.Settled += LinkOpened;
        bindings.OnDispose(() => platform.Launches.Settled -= LinkOpened);
        bindings.On(delete, nameof(DeleteBackupViewModel.IsConfirmingInBrowser), Refresh);
        return section;
    }

    private Gtk.Box Confirming()
    {
        var confirming = Section(nameof(DeleteBackupViewModel.IsConfirmingInBrowser), () => delete.IsConfirmingInBrowser);
        var body = DialogLayout.Paragraph(Text.SettingsDeleteBackupConfirmBody);
        var spinner = Spinners.Create(16);
        spinner.SetHalign(Gtk.Align.Start);
        confirming.Append(body);
        confirming.Append(spinner);
        bindings.On(delete, nameof(DeleteBackupViewModel.IsConfirmingInBrowser), () =>
        {
            if (delete.IsConfirmingInBrowser)
            {
                A11y.Announce(body, Text.SettingsDeleteBackupConfirmBody, Gtk.AccessibleAnnouncementPriority.Medium);
            }
        });
        return confirming;
    }

    private Gtk.Box Message()
    {
        var section = Section(nameof(DeleteBackupViewModel.HasMessage), () => delete.HasMessage);
        var message = DialogLayout.Paragraph(null);
        message.SetSelectable(true);
        message.SetFocusable(false);
        bindings.On(delete, nameof(DeleteBackupViewModel.Message), () =>
        {
            message.SetText(delete.Message ?? string.Empty);
            if (delete.Message is { } text)
            {
                A11y.Announce(message, text, Gtk.AccessibleAnnouncementPriority.High);
            }
        });
        section.Append(message);
        return section;
    }

    private Gtk.Box Others()
    {
        var others = Section(nameof(DeleteBackupViewModel.HasOtherBackups), () => delete.HasOtherBackups);
        var list = Gtk.ListBox.New();
        list.AddCssClass("boxed-list");
        list.SetSelectionMode(Gtk.SelectionMode.None);
        bindings.On(delete, nameof(DeleteBackupViewModel.OtherBackups), () =>
        {
            list.RemoveAll();
            foreach (var name in delete.OtherBackups)
            {
                var row = Rows.Action(name);
                row.SetActivatable(false);
                list.Append(row);
            }
        });
        others.Append(list);
        var advice = DialogLayout.Paragraph(null);
        bindings.Text(advice, delete, nameof(DeleteBackupViewModel.OtherBackupsAdvice), () => delete.OtherBackupsAdvice);
        others.Append(advice);
        return others;
    }

    private Gtk.Box Detail()
    {
        var section = Section(nameof(DeleteBackupViewModel.HasDetail), () => delete.HasDetail);
        var detail = DialogLayout.Paragraph(null, "dim-label");
        detail.SetSelectable(true);
        detail.SetFocusable(false);
        bindings.Text(detail, delete, nameof(DeleteBackupViewModel.Detail), () => delete.Detail);
        section.Append(detail);
        return section;
    }

    private sealed class Reopening(LinuxPlatform platform) : IBrowser
    {
        public void Open(Uri url) => _ = Guard.Task(platform.OpenAsync(url));
    }
}
