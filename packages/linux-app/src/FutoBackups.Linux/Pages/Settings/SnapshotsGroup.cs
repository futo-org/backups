using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public static class SnapshotsGroup
{
    public const string RetentionRow = "settings-retention";
    public const string WriteOnceRow = "settings-write-once";
    public const string FieldEntryPrefix = "settings-retention-";
    public const string ResetButton = "settings-retention-reset";
    public const string ApplyButton = "settings-retention-apply";

    public static (string Error, string Notice) WriteOnceNotices(string text, string? error) =>
        error is not null && text == error ? (error, string.Empty) : (string.Empty, text);

    public static Adw.PreferencesGroup Create(SettingsContext context)
    {
        var settings = context.Settings;
        var bindings = context.Bindings;
        var retention = settings.Retention;
        var group = SettingsContext.Group("settings-snapshots", Text.SettingsSnapshots, Text.SettingsRetentionWarning);

        var choices = Rows.Combo(Text.SettingsDeleteOldSnapshots, settings.RetentionDescription, Gtk.StringList.New([.. SettingsViewModel.RetentionChoices]));
        choices.SetName(RetentionRow);
        bindings.On(settings, nameof(SettingsViewModel.RetentionDescription), () => choices.SetSubtitle(settings.RetentionDescription));
        bindings.Selected(choices, settings, nameof(SettingsViewModel.RetentionIndex), () => settings.RetentionIndex, value => settings.RetentionIndex = value);
        bindings.Sensitive(choices, settings, nameof(SettingsViewModel.CanChangeRetention), () => settings.CanChangeRetention);
        group.Add(choices);

        var rows = new List<Gtk.Widget>();
        var errors = new List<(MessageRow Row, Func<string?> Text)>();
        void ShowError(MessageRow row, Func<string?> text) => row.Set(settings.IsEditingCustomRetention ? text() ?? string.Empty : string.Empty);
        void AddError(MessageRow row, System.ComponentModel.INotifyPropertyChanged source, string property, Func<string?> text)
        {
            errors.Add((row, text));
            bindings.On(source, property, () => ShowError(row, text));
            group.Add(row.Row);
        }

        Gtk.Entry? first = null;
        foreach (var field in retention.Fields)
        {
            var row = Rows.Action(field.Title, field.Detail);
            var entry = SettingsContext.SuffixEntry(row, FieldEntryPrefix + field.Field.ToString().ToLowerInvariant(), 6, field.Title, field.Detail);
            entry.SetAlignment(1);
            entry.SetPlaceholderText(field.Placeholder);
            entry.SetInputPurpose(field.Field == RetentionField.Last ? Gtk.InputPurpose.Digits : Gtk.InputPurpose.FreeForm);
            bindings.Entry(entry, field, nameof(RetentionFieldItem.Draft), () => field.Draft, value => field.Draft = value);
            bindings.CssClass(entry, "error", field, nameof(RetentionFieldItem.HasError), () => field.HasError);
            context.OnEnter(entry, () => retention.ApplyCommand.ExecuteAsync(null));
            first ??= entry;
            bindings.Sensitive(row, settings, nameof(SettingsViewModel.CanChangeRetention), () => settings.CanChangeRetention);
            rows.Add(row);
            group.Add(row);
            AddError(Rows.Error(), field, nameof(RetentionFieldItem.Error), () => field.Error);
        }

        var hint = Gtk.Label.New(Text.SettingsRetentionDurationsHint);
        hint.AddCssClass("dim-label");
        hint.AddCssClass("caption");
        hint.SetWrap(true);
        hint.SetXalign(0);
        hint.SetHexpand(true);
        var reset = SettingsContext.Button(Text.SettingsRetentionReset);
        reset.SetName(ResetButton);
        bindings.Command(reset, retention.ResetCommand);
        var apply = SettingsContext.Button(Text.CommonApply);
        apply.SetName(ApplyButton);
        bindings.Command(apply, retention.ApplyCommand, extra: () => settings.CanChangeRetention,
            extraSource: settings, extraNames: [nameof(SettingsViewModel.CanChangeRetention)]);
        var applyBox = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        applyBox.SetMarginTop(8);
        applyBox.SetMarginBottom(8);
        applyBox.SetMarginStart(12);
        applyBox.SetMarginEnd(12);
        applyBox.Append(hint);
        applyBox.Append(reset);
        applyBox.Append(apply);
        var applyRow = Adw.PreferencesRow.New();
        applyRow.SetActivatable(false);
        applyRow.SetFocusable(false);
        applyRow.SetChild(applyBox);
        group.Add(applyRow);
        AddError(Rows.Error(), retention, nameof(RetentionEditor.Error), () => retention.Error);
        context.ToastWhenSaved(apply, retention, nameof(RetentionEditor.IsSaved), () => retention.IsSaved);

        var editing = settings.IsEditingCustomRetention;
        void ShowActions()
        {
            var custom = settings.IsEditingCustomRetention;
            applyRow.SetVisible(custom || retention.IsDirty);
            hint.SetVisible(custom);
            apply.SetVisible(custom);
        }

        bindings.On(retention, nameof(RetentionEditor.IsDirty), ShowActions);
        bindings.On(settings, nameof(SettingsViewModel.IsEditingCustomRetention), () =>
        {
            var now = settings.IsEditingCustomRetention;
            ShowActions();
            foreach (var row in rows)
            {
                row.SetVisible(now);
            }

            foreach (var (row, text) in errors)
            {
                ShowError(row, text);
            }

            if (now && !editing)
            {
                first?.GrabFocus();
            }

            editing = now;
        });

        var writeOnce = Rows.Switch(settings.WriteOnceTitle, settings.WriteOnceHint);
        writeOnce.SetName(WriteOnceRow);
        bindings.On(settings, [nameof(SettingsViewModel.WriteOnceTitle), nameof(SettingsViewModel.WriteOnceHint)], () =>
        {
            writeOnce.SetTitle(settings.WriteOnceTitle);
            writeOnce.SetSubtitle(settings.WriteOnceHint);
        });
        bindings.Switch(writeOnce, settings, nameof(SettingsViewModel.IsWriteOnce), () => settings.IsWriteOnce, value => settings.IsWriteOnce = value);
        bindings.Visible(writeOnce, settings, nameof(SettingsViewModel.IsFutoOn), () => settings.IsFutoOn);
        var waiting = Rows.Notice();
        var failed = Rows.Error();
        bindings.On(settings, [nameof(SettingsViewModel.WriteOnceText), nameof(SettingsViewModel.WriteOnceError)], () =>
        {
            var (error, notice) = WriteOnceNotices(settings.WriteOnceText, settings.WriteOnceError);
            failed.Set(error);
            waiting.Set(notice);
        });
        group.Add(writeOnce);
        group.Add(waiting.Row);
        group.Add(failed.Row);
        return group;
    }
}
