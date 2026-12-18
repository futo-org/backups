using System.Windows.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class StorageGroup
{
    public const string SizeRow = "settings-storage";
    public const string FutoRow = "settings-storage-futo";
    public const string S3Row = "settings-storage-s3";
    public const string OrderRow = "settings-backup-order";

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-storage", Text.SettingsStorage, Text.StorageEachKeepsOwn);

        var size = Rows.Action(settings.StorageText);
        size.SetName(SizeRow);
        var manage = SettingsContext.Button(Text.SettingsManageAccount);
        bindings.Command(manage, settings.OpenAccountCommand);
        bindings.Visible(manage, settings, nameof(SettingsViewModel.ShowsManageAccount), () => settings.ShowsManageAccount);
        size.AddSuffix(manage);
        bindings.On(settings, nameof(SettingsViewModel.StorageText), () => size.SetTitle(settings.StorageText));

        var futo = Rows.Action(Text.CommonAppName, settings.FutoDetail);
        futo.SetName(FutoRow);
        bindings.On(settings, nameof(SettingsViewModel.FutoDetail), () => futo.SetSubtitle(settings.FutoDetail));
        futo.AddSuffix(Suffixes(
            context,
            SettingUp(context, nameof(SettingsViewModel.IsSettingUpFuto), () => settings.IsSettingUpFuto),
            Action(context, Text.CommonSignIn, Text.CommonAppName, settings.SignInToFutoCommand, nameof(SettingsViewModel.ShowsFutoSignIn), () => settings.ShowsFutoSignIn),
            Action(context, Text.StorageBackUpHere, Text.CommonAppName, settings.SetUpFutoCommand, nameof(SettingsViewModel.ShowsFutoSetUp), () => settings.ShowsFutoSetUp),
            Action(context, Text.StorageStop, Text.CommonAppName, settings.StopFutoCommand, nameof(SettingsViewModel.IsFutoOn), () => settings.IsFutoOn)));

        var s3 = Rows.Action(Text.StorageS3, settings.S3Detail);
        s3.SetName(S3Row);
        bindings.On(settings, nameof(SettingsViewModel.S3Detail), () => s3.SetSubtitle(settings.S3Detail));
        s3.AddSuffix(Suffixes(
            context,
            SettingUp(context, nameof(SettingsViewModel.IsSettingUpS3), () => settings.IsSettingUpS3),
            Action(context, Text.StorageSetUp, Text.StorageS3, settings.EditS3StorageCommand, nameof(SettingsViewModel.ShowsS3SetUp), () => settings.ShowsS3SetUp),
            Action(context, Text.S3Change, Text.StorageS3, settings.EditS3StorageCommand, nameof(SettingsViewModel.HasS3), () => settings.HasS3),
            Action(context, Text.StorageStop, Text.StorageS3, settings.StopS3Command, nameof(SettingsViewModel.HasS3), () => settings.HasS3)));

        var error = Rows.Error();
        context.Message(error, settings, nameof(SettingsViewModel.StorageError), () => settings.StorageError);

        var order = Rows.Combo(Text.SettingsBackupOrder, null, Gtk.StringList.New([.. SettingsViewModel.BackupOrderLabels]));
        order.SetName(OrderRow);
        order.SetUseSubtitle(true);
        A11y.Description(order, Text.SettingsBackupOrderHint);
        var orderHint = Rows.Notice();
        bindings.On(settings, nameof(SettingsViewModel.ShowsBackupOrder), () => orderHint.Set(settings.ShowsBackupOrder ? Text.SettingsBackupOrderHint : string.Empty));
        bindings.Selected(order, settings, nameof(SettingsViewModel.BackupOrderIndex), () => settings.BackupOrderIndex, value => settings.BackupOrderIndex = value);
        bindings.Visible(order, settings, nameof(SettingsViewModel.ShowsBackupOrder), () => settings.ShowsBackupOrder);
        bindings.Sensitive(order, settings, nameof(SettingsViewModel.CanChangeStorage), () => settings.CanChangeStorage);

        group.Add(size);
        group.Add(futo);
        group.Add(s3);
        group.Add(error.Row);
        group.Add(order);
        group.Add(orderHint.Row);
        return group;
    }

    private static Gtk.Box Suffixes(SettingsContext context, params Gtk.Widget[] children)
    {
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        box.SetValign(Gtk.Align.Center);
        foreach (var child in children)
        {
            box.Append(child);
        }

        context.WhenCompact(compact => box.SetOrientation(compact ? Gtk.Orientation.Vertical : Gtk.Orientation.Horizontal));
        return box;
    }

    private static Gtk.Widget SettingUp(SettingsContext context, string property, Func<bool> visible)
    {
        var spinner = Spinners.Create(16, Text.StorageSettingUp);
        spinner.SetValign(Gtk.Align.Center);
        context.Bindings.Visible(spinner, context.Settings, property, visible);
        return spinner;
    }

    private static Gtk.Button Action(SettingsContext context, string label, string place, ICommand command, string visibleProperty, Func<bool> visible)
    {
        var settings = context.Settings;
        var button = SettingsContext.Button(label);
        A11y.Description(button, place);
        context.Bindings.Command(button, command, extra: () => settings.CanChangeStorage, extraSource: settings, extraNames: [nameof(SettingsViewModel.CanChangeStorage)]);
        context.Bindings.Visible(button, settings, visibleProperty, visible);
        return button;
    }
}
