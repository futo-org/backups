using FutoBackups.Core.Models;

using Microsoft.UI.Xaml.Controls;

namespace FutoBackups;

public sealed partial class SignInDialog : ContentDialog
{
    public SignInDialog(LoginState.Waiting login)
    {
        Login = login;
        InitializeComponent();
    }

    public LoginState.Waiting Login { get; }

    private void OpenBrowser_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args)
    {
        args.Cancel = true;
        Platform.FileExplorer.OpenUrl(Login.Url);
    }

    private void CopyCode_Click(ContentDialog sender, ContentDialogButtonClickEventArgs args)
    {
        args.Cancel = true;
        Platform.FileExplorer.Copy(Login.UserCode);
    }
}
