using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform.Tray;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Binding;

public sealed record AttentionMark(bool Shown, string RowDescription, TrayStatus Tray)
{
    public static AttentionMark For(bool needsAttention, string status, string? progress) => new(
        needsAttention,
        progress is not null ? string.Format(CultureInfo.CurrentCulture, Text.StatusProgressDescription, status, progress) : needsAttention ? Text.StatusNeedsAttention : string.Empty,
        needsAttention ? TrayStatus.NeedsAttention : TrayStatus.Active);

    public static AttentionMark Of(StatusViewModel status) => For(status.NeedsAttention, status.StatusTitle, status.SidebarProgress);
}
