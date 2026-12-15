using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class LinuxAppShell(Action<string> revealPage, Action quit) : IAppShell
{
    public void ShowFolders() => revealPage("folders");

    public void Quit() => quit();
}
