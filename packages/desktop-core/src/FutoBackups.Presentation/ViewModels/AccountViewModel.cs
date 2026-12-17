using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;

namespace FutoBackups.Presentation.ViewModels;

public sealed class AccountViewModel(AppModel model) : ModelViewModel(model)
{
    public string Email => EmailOf(Model);

    public string Initials => InitialsOf(Email);

    public string ServerLine => ServerLineOf(Model);

    internal static string EmailOf(AppModel model) => model.Account?.Email ?? Text.SettingsSignedIn;

    internal static string InitialsOf(string email) => email.Length > 0 ? email[..1].ToUpperInvariant() : string.Empty;

    internal static string ServerLineOf(AppModel model) => $"{model.Config.Host} · {model.Config.ServerDisplayName}";
}
