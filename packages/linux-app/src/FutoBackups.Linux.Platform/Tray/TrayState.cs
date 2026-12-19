namespace FutoBackups.Linux.Platform.Tray;

public enum TrayStatus
{
    Passive,
    Active,
    NeedsAttention,
}

public sealed record TrayMenuItem(int Id, string Label, bool Enabled = true, bool IsSeparator = false)
{
    public static TrayMenuItem Separator(int id) => new(id, string.Empty, false, true);
}

public sealed record TrayState(string IconName, string Title, string ToolTip, TrayStatus Status, IReadOnlyList<TrayMenuItem> Menu);
