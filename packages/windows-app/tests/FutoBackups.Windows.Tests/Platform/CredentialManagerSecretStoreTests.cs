using System.ComponentModel;

using FutoBackups.Platform;

namespace FutoBackups.Windows.Tests.Platform;

public class CredentialManagerSecretStoreTests
{
    [Fact]
    public void AWindowsErrorIsReportedWithItsCode() =>
        Assert.Equal("FUTO Backups could not use Credential Manager (error 1312).", new CredentialManagerSecretStore().FailureMessage(new Win32Exception(1312)));

    [Fact]
    public void AnyOtherErrorIsReportedWithItsResultCode() =>
        Assert.Equal($"FUTO Backups could not use Credential Manager (error {new InvalidOperationException().HResult}).", new CredentialManagerSecretStore().FailureMessage(new InvalidOperationException()));
}
