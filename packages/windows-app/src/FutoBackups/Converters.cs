using FutoBackups.Core.Api;
using FutoBackups.Core.Status;
using FutoBackups.Presentation;

using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace FutoBackups;

public static class Converters
{
    public static Brush TintBrush(StatusTint tint) => (Brush)Application.Current.Resources[tint switch
    {
        StatusTint.Success => "SystemFillColorSuccessBrush",
        StatusTint.Caution => "SystemFillColorCautionBrush",
        StatusTint.Critical => "SystemFillColorCriticalBrush",
        StatusTint.Neutral => "TextFillColorSecondaryBrush",
        _ => "AccentTextFillColorPrimaryBrush",
    }];

    public static InfoBarSeverity Severity(StatusTint tint) => tint switch
    {
        StatusTint.Critical => InfoBarSeverity.Error,
        StatusTint.Caution => InfoBarSeverity.Warning,
        StatusTint.Success => InfoBarSeverity.Success,
        _ => InfoBarSeverity.Informational,
    };

    public static InfoBarSeverity AnnouncementBarSeverity(AnnouncementSeverity severity) => severity switch
    {
        AnnouncementSeverity.Danger => InfoBarSeverity.Error,
        AnnouncementSeverity.Warning => InfoBarSeverity.Warning,
        AnnouncementSeverity.Success => InfoBarSeverity.Success,
        _ => InfoBarSeverity.Informational,
    };

    public static ContentDialogButton Button(DialogButton button) => button == DialogButton.Primary ? ContentDialogButton.Primary : ContentDialogButton.None;

    public static Thickness Divider(bool isFirst) => isFirst ? new Thickness(0) : new Thickness(0, 1, 0, 0);
}
