using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform.Keyring;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Dialogs;

public sealed record OwnerCheckWording(string Heading, string Body, string Confirm);

public static class OwnerCheckAlert
{
    public static OwnerCheckWording For(SecretStorage storage) =>
        new(
            Text.KeyOwnerCheckMissingShowTitle,
            storage == SecretStorage.File ? Text.KeyOwnerCheckMissingFile : Text.KeyOwnerCheckMissingKeyring,
            Text.KeyShowAnyway);

    public static Task<bool> AskAsync(LinuxDialogs dialogs, SecretStorage storage)
    {
        var wording = For(storage);
        return dialogs.ConfirmAsync(wording.Heading, wording.Body, wording.Confirm, Text.CommonCancel, ConfirmKind.Normal);
    }
}
