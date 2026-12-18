using System.Windows.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public enum S3FormStatus
{
    None,
    Checking,
    Failed,
    Reachable,
}

public sealed class S3StorageForm : IDisposable
{
    public const string EndpointRow = "s3-endpoint";
    public const string RegionRow = "s3-region";
    public const string BucketRow = "s3-bucket";
    public const string FolderRow = "s3-folder";
    public const string AccessKeyRow = "s3-access-key-id";
    public const string SecretRow = "s3-secret-access-key";
    public const string InsecureTlsRow = "s3-insecure-tls";

    private static readonly string[] StatusProperties =
        [nameof(S3StorageFormViewModel.IsBusy), nameof(S3StorageFormViewModel.HasError), nameof(S3StorageFormViewModel.Error), nameof(S3StorageFormViewModel.ShowsReachable)];

    private static readonly string[] PrimaryProperties =
        [nameof(S3StorageFormViewModel.ShowsConfirm), nameof(S3StorageFormViewModel.IsIdle)];

    private readonly Bindings bindings = new();
    private readonly S3StorageFormViewModel form;
    private readonly Adw.EntryRow endpoint;

    public S3StorageForm(S3StorageFormViewModel form)
    {
        this.form = form;
        var group = Adw.PreferencesGroup.New();

        endpoint = Field(EndpointRow, Text.S3Endpoint, S3StorageFormViewModel.EndpointPlaceholder, nameof(S3StorageFormViewModel.Endpoint), () => form.Endpoint, value => form.Endpoint = value);
        endpoint.SetInputPurpose(Gtk.InputPurpose.Url);
        var region = Field(RegionRow, Text.S3Region, S3StorageFormViewModel.RegionPlaceholder, nameof(S3StorageFormViewModel.Region), () => form.Region, value => form.Region = value);
        var bucket = Field(BucketRow, Text.S3Bucket, null, nameof(S3StorageFormViewModel.Bucket), () => form.Bucket, value => form.Bucket = value);
        var folder = Field(FolderRow, Text.S3Folder, Text.S3Optional, nameof(S3StorageFormViewModel.Prefix), () => form.Prefix, value => form.Prefix = value);
        var accessKey = Field(AccessKeyRow, Text.S3AccessKeyId, null, nameof(S3StorageFormViewModel.AccessKeyId), () => form.AccessKeyId, value => form.AccessKeyId = value);

        var secret = Adw.PasswordEntryRow.New();
        secret.SetName(SecretRow);
        secret.SetTitle(Text.S3SecretAccessKey);
        secret.SetUseMarkup(false);
        Editable(secret, nameof(S3StorageFormViewModel.SecretAccessKey), () => form.SecretAccessKey, value => form.SecretAccessKey = value);
        var secretHint = Rows.Notice();
        bindings.On(form, [nameof(S3StorageFormViewModel.SecretPlaceholder), nameof(S3StorageFormViewModel.SecretAccessKey)], () =>
        {
            var hint = SecretHint(form);
            secretHint.Set(hint);
            A11y.Description(secret, hint);
        });

        var insecure = Rows.Switch(Text.S3InsecureTls, Text.S3InsecureTlsCaption);
        insecure.SetName(InsecureTlsRow);
        bindings.Switch(insecure, form, nameof(S3StorageFormViewModel.InsecureTls), () => form.InsecureTls, value => form.InsecureTls = value);
        bindings.Visible(insecure, form, nameof(S3StorageFormViewModel.OffersInsecureTls), () => form.OffersInsecureTls);
        bindings.Sensitive(insecure, form, nameof(S3StorageFormViewModel.IsIdle), () => form.IsIdle);

        group.Add(endpoint);
        group.Add(HttpWarning());
        group.Add(region);
        group.Add(bucket);
        group.Add(folder);
        group.Add(accessKey);
        group.Add(secret);
        group.Add(secretHint.Row);
        group.Add(insecure);

        Root = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        Root.Append(group);
        Root.Append(Status());
    }

    public Gtk.Box Root { get; }

    public static string PrimaryLabel(S3StorageFormViewModel form) => form.ShowsConfirm ? form.ConfirmText : Text.S3Check;

    public static ICommand PrimaryCommand(S3StorageFormViewModel form) => form.ShowsConfirm ? form.ConfirmCommand : form.CheckCommand;

    public static S3FormStatus StatusOf(S3StorageFormViewModel form) =>
        form.IsBusy ? S3FormStatus.Checking
        : form.HasError ? S3FormStatus.Failed
        : form.ShowsReachable ? S3FormStatus.Reachable
        : S3FormStatus.None;

    public static string SecretHint(S3StorageFormViewModel form) => form.SecretAccessKey.Length == 0 ? form.SecretPlaceholder : string.Empty;

    public static void Run(S3StorageFormViewModel form)
    {
        var command = PrimaryCommand(form);
        if (form.IsIdle && command.CanExecute(null))
        {
            command.Execute(null);
        }
    }

    public void BindPrimary(Gtk.Button button)
    {
        bindings.On(form, PrimaryProperties, () =>
        {
            var label = PrimaryLabel(form);
            button.SetLabel(label);
            A11y.Label(button, label);
            button.SetSensitive(form.IsIdle);
        });
        bindings.Clicked(button, () => Run(form));
    }

    public void Focus() => endpoint.GrabFocus();

    public void Dispose() => bindings.Dispose();

    private Adw.EntryRow Field(string name, string title, string? hint, string property, Func<string> get, Action<string> set)
    {
        var row = Rows.Entry(title);
        row.SetName(name);
        if (hint is not null)
        {
            row.SetTooltipText(hint);
            A11y.Description(row, hint);
        }

        Editable(row, property, get, set);
        return row;
    }

    private void Editable(Adw.EntryRow row, string property, Func<string> get, Action<string> set)
    {
        row.SetInputHints(Gtk.InputHints.NoSpellcheck | Gtk.InputHints.NoEmoji);
        bindings.Entry(row, form, property, get, set);
        bindings.Sensitive(row, form, nameof(S3StorageFormViewModel.IsIdle), () => form.IsIdle);
        bindings.Signal<Adw.EntryRow>(handler => row.OnEntryActivated += handler, handler => row.OnEntryActivated -= handler, (_, _) => Run(form));
    }

    private Adw.PreferencesRow HttpWarning()
    {
        var icon = LinuxIcons.Image(LinuxIcons.Warning);
        icon.AddCssClass("warning");
        icon.SetValign(Gtk.Align.Start);
        A11y.Hidden(icon);
        var label = Gtk.Label.New(Text.S3EndpointUnencrypted);
        label.AddCssClass("caption");
        label.SetWrap(true);
        label.SetWrapMode(Pango.WrapMode.WordChar);
        label.SetXalign(0);
        label.SetHexpand(true);
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        box.SetMarginTop(8);
        box.SetMarginBottom(8);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        box.Append(icon);
        box.Append(label);
        var row = Adw.PreferencesRow.New();
        row.SetActivatable(false);
        row.SetFocusable(false);
        row.SetChild(box);
        var shown = false;
        bindings.On(form, nameof(S3StorageFormViewModel.UsesHttp), () =>
        {
            row.SetVisible(form.UsesHttp);
            if (form.UsesHttp && !shown)
            {
                A11y.Announce(label, Text.S3EndpointUnencrypted, Gtk.AccessibleAnnouncementPriority.Medium);
            }

            shown = form.UsesHttp;
        });
        return row;
    }

    private Gtk.Box Status()
    {
        var checkingLabel = Gtk.Label.New(Text.S3Checking);
        checkingLabel.AddCssClass("dim-label");
        var checking = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        checking.Append(spinner);
        checking.Append(checkingLabel);

        var errorIcon = LinuxIcons.Image(LinuxIcons.Warning);
        errorIcon.AddCssClass("error");
        errorIcon.SetValign(Gtk.Align.Start);
        A11y.Hidden(errorIcon);
        var errorLabel = Gtk.Label.New(null);
        errorLabel.AddCssClass("error");
        errorLabel.SetWrap(true);
        errorLabel.SetWrapMode(Pango.WrapMode.WordChar);
        errorLabel.SetSelectable(true);
        errorLabel.SetXalign(0);
        errorLabel.SetHexpand(true);
        var failed = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        failed.Append(errorIcon);
        failed.Append(errorLabel);

        var reachableIcon = LinuxIcons.Image(LinuxIcons.Done);
        reachableIcon.AddCssClass("success");
        A11y.Hidden(reachableIcon);
        var reachableLabel = Gtk.Label.New(Text.S3Reachable);
        reachableLabel.AddCssClass("success");
        reachableLabel.AddCssClass("heading");
        reachableLabel.SetWrap(true);
        reachableLabel.SetXalign(0);
        var reachable = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        reachable.Append(reachableIcon);
        reachable.Append(reachableLabel);

        var status = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        status.SetMarginStart(6);
        status.SetMarginEnd(6);
        status.Append(checking);
        status.Append(failed);
        status.Append(reachable);
        var shown = S3FormStatus.None;
        bindings.On(form, StatusProperties, () =>
        {
            var now = StatusOf(form);
            checking.SetVisible(now == S3FormStatus.Checking);
            failed.SetVisible(now == S3FormStatus.Failed);
            reachable.SetVisible(now == S3FormStatus.Reachable);
            status.SetVisible(now != S3FormStatus.None);
            errorLabel.SetText(form.Error ?? string.Empty);
            if (now != shown)
            {
                switch (now)
                {
                    case S3FormStatus.Checking:
                        A11y.Announce(checkingLabel, Text.S3Checking, Gtk.AccessibleAnnouncementPriority.Medium);
                        break;
                    case S3FormStatus.Failed:
                        A11y.Announce(errorLabel, form.Error ?? string.Empty, Gtk.AccessibleAnnouncementPriority.High);
                        break;
                    case S3FormStatus.Reachable:
                        A11y.Announce(reachableLabel, Text.S3Reachable, Gtk.AccessibleAnnouncementPriority.Medium);
                        break;
                }
            }

            shown = now;
        });
        return status;
    }
}
