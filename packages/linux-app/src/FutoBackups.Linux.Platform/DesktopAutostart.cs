namespace FutoBackups.Linux.Platform;

public sealed class DesktopAutostart(string? currentDesktop, bool startedAtLogin)
{
    public const string Target = "xdg-desktop-autostart.target";
    public const string CurrentDesktopVariable = "XDG_CURRENT_DESKTOP";

    private static readonly HashSet<string> DesktopsThatStartLoginItems = new(StringComparer.OrdinalIgnoreCase)
    {
        "GNOME", "KDE", "XFCE", "X-Cinnamon", "Cinnamon", "MATE", "LXQt", "LXDE", "Unity", "Pantheon", "Budgie", "Deepin",
        "DDE", "UKUI", "Enlightenment", "Trinity", "TDE",
    };

    public static bool SkipsLoginItems(string? currentDesktop, bool targetActive, bool startedAtLogin) =>
        !startedAtLogin && !targetActive && !StartsLoginItems(currentDesktop);

    private bool ranAtLogin = startedAtLogin;
    private int reads;

    public bool LoginItemsSkipped
    {
        get;
        private set
        {
            if (field == value) return;
            field = value;
            LoginItemsSkippedChanged?.Invoke();
        }
    }

    public event Action? LoginItemsSkippedChanged;

    public async Task RefreshAsync(Func<Task<bool>> readTargetActive)
    {
        if (ranAtLogin) return;
        var ticket = ++reads;
        var targetActive = await readTargetActive();
        if (ticket == reads)
        {
            LoginItemsSkipped = SkipsLoginItems(currentDesktop, targetActive, ranAtLogin);
        }
    }

    public void MarkStartedAtLogin()
    {
        ranAtLogin = true;
        LoginItemsSkipped = false;
    }

    private static bool StartsLoginItems(string? currentDesktop) =>
        (currentDesktop ?? string.Empty)
            .Split(':', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Any(DesktopsThatStartLoginItems.Contains);
}
