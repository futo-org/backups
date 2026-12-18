using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Pages.Settings;

public static class SecurityGroup
{
    public const string RecoveryKeyRow = "settings-recovery-key";
    public const string ShowKeyButton = "settings-show-recovery-key";
    public const string RevealedKeyRow = "settings-revealed-key";
    public const string KeyringFileRow = "settings-keyring-file";
    public const string ChangeKeyRow = "settings-change-recovery-key";

    public static readonly Uri KeyringHelp = new(Links.Help, "/help/troubleshooting#keyring");

    public static string KeyringFileHint(string secretsFile, string home) =>
        string.Format(CultureInfo.CurrentCulture, Text.SettingsKeyringFileHint, Format.AbbreviatedPath(secretsFile, home, PathStyle.Unix));

    public static string ChangeKeyHint(string? helperVersion) => helperVersion is null ? Text.SettingsChangeKeyNoHelper : string.Empty;

    public static string ChangeKeySubtitle(string? blocker, string? helperVersion) => blocker ?? ChangeKeyHint(helperVersion);

    public static Adw.PreferencesGroup Create(SettingsContext context, RecoveryKeyCardViewModel revealed, string secretsFile)
    {
        var settings = context.Settings;
        var services = context.Services;
        var bindings = context.Bindings;
        var group = SettingsContext.Group("settings-security", Text.SettingsSecurity);

        var recoveryKey = Rows.Action(Text.KeyRecoveryKey, Text.SettingsRecoveryKeyHint);
        recoveryKey.SetName(RecoveryKeyRow);
        var show = SettingsContext.Button(Text.KeyShowRecoveryKey);
        show.SetName(ShowKeyButton);
        var focus = new FocusReturn(show);
        bindings.Clicked(show, focus.Arm);
        bindings.Command(show, settings.RevealRecoveryKeyCommand);
        bindings.Visible(show, settings, nameof(SettingsViewModel.IsKeyHidden), () => settings.IsKeyHidden);
        recoveryKey.AddSuffix(show);

        var card = new RecoveryKeyCard(revealed, context.Toasts);
        bindings.Add(card);
        card.Root.SetMarginTop(12);
        card.Root.SetMarginBottom(12);
        card.Root.SetMarginStart(12);
        card.Root.SetMarginEnd(12);
        context.WhenCompact(compact => card.Compact = compact);
        var keyRow = Adw.PreferencesRow.New();
        keyRow.SetName(RevealedKeyRow);
        keyRow.SetActivatable(false);
        keyRow.SetFocusable(false);
        keyRow.SetChild(card.Root);
        bindings.Visible(keyRow, settings, nameof(SettingsViewModel.IsKeyRevealed), () => settings.IsKeyRevealed);
        void Settled()
        {
            if (!settings.RevealRecoveryKeyCommand.CanExecute(null))
            {
                focus.Displaced();
                return;
            }

            focus.Return(settings.IsKeyRevealed ? card.FocusTarget : show);
        }

        void CanExecuteChanged(object? sender, EventArgs args) => Settled();
        settings.RevealRecoveryKeyCommand.CanExecuteChanged += CanExecuteChanged;
        bindings.OnDispose(() => settings.RevealRecoveryKeyCommand.CanExecuteChanged -= CanExecuteChanged);
        bindings.On(settings, nameof(SettingsViewModel.IsKeyRevealed), Settled);

        var changeKey = Rows.Action(Text.KeyChangeRecoveryKey);
        changeKey.SetName(ChangeKeyRow);
        var refreshChangeKey = context.Activates(changeKey, settings.ChangeRecoveryKeyCommand,
            () => settings.CanChangeRecoveryKey && services.HelperVersion is not null, settings, [nameof(SettingsViewModel.CanChangeRecoveryKey)], opensDialog: true);
        void HelperChanged()
        {
            changeKey.SetSubtitle(ChangeKeySubtitle(settings.IsRecoveryKeyChangeBlocked ? settings.RecoveryKeyChangeBlocker : null, services.HelperVersion));
            refreshChangeKey();
        }

        bindings.On(settings, nameof(SettingsViewModel.RecoveryKeyChangeBlocker), HelperChanged);
        services.HelperVersionChanged += HelperChanged;
        bindings.OnDispose(() => services.HelperVersionChanged -= HelperChanged);

        var keyringFile = Rows.Action(Text.SettingsKeyringFileTitle, KeyringFileHint(secretsFile, settings.Model.Home));
        keyringFile.SetName(KeyringFileRow);
        keyringFile.SetSubtitleSelectable(true);
        keyringFile.AddPrefix(SettingsContext.Decoration(LinuxIcons.Warning, "warning"));
        var learnMore = SettingsContext.Button(Text.CommonLearnMore);
        bindings.Clicked(learnMore, () => services.Browser.Open(KeyringHelp));
        keyringFile.AddSuffix(learnMore);
        void StorageChanged() => keyringFile.SetVisible(services.SecretStorage == SecretStorage.File);
        StorageChanged();
        services.SecretStorageChanged += StorageChanged;
        bindings.OnDispose(() => services.SecretStorageChanged -= StorageChanged);

        group.Add(recoveryKey);
        group.Add(keyRow);
        group.Add(changeKey);
        group.Add(keyringFile);
        return group;
    }
}
