using System.Text.Json;

using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.State;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Keyring;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class PlatformAdapterTests
{
    [Fact]
    public void TheSecretStoreKeepsEachSecretUnderItsSharedName()
    {
        var secrets = new Named();
        var store = KeyringStore(secrets);

        store.Set(SecretKey.AccessToken, "token");
        store.Set(SecretKey.MasterKey, "key");
        store.Set(SecretKey.PendingKeyRotation, "pending");
        Assert.Equal("pending", secrets.Values["pending-key-rotation"]);
        store.Delete(SecretKey.PendingKeyRotation);

        Assert.Equal(new Dictionary<string, string> { ["access-token"] = "token", ["master-key"] = "key" }, secrets.Values);
        Assert.Equal("key", store.Get(SecretKey.MasterKey));
        Assert.Null(store.Get(SecretKey.PendingKeyRotation));
    }

    [Fact]
    public void ALockedKeyringSaysToUnlockIt()
    {
        var store = KeyringStore(new Named());
        const string Locked = "FUTO Backups could not use the keyring because it is locked. Unlock it, then try again.";

        Assert.Equal(Locked, store.FailureMessage(new SecretLockedException()));
        Assert.Equal(Locked, store.FailureMessage(new DBusErrorReplyException("org.freedesktop.Secret.Error.IsLocked", "Cannot get secret of a locked object")));
    }

    [Fact]
    public void ADismissedKeyringRequestSaysToApproveItNextTime() =>
        Assert.Equal(
            "FUTO Backups could not use the keyring because its request was dismissed. Try again, then approve the request when the keyring asks.",
            KeyringStore(new Named()).FailureMessage(new SecretPromptDismissedException()));

    [Fact]
    public void OtherKeyringFailuresSayWhatToDoAndKeepTheDBusError()
    {
        var store = KeyringStore(new Named());
        const string Failed = "FUTO Backups could not use the keyring. Try again, or contact FUTO support if it keeps happening. Details: ";

        Assert.Equal(Failed + "org.freedesktop.DBus.Error.NoReply: Did not receive a reply", store.FailureMessage(new DBusErrorReplyException("org.freedesktop.DBus.Error.NoReply", "Did not receive a reply")));
        Assert.Equal(Failed + "The keyring did not answer in time", store.FailureMessage(new SecretServiceTimeoutException()));
        Assert.Equal(Failed + "The keyring did not create its default collection", store.FailureMessage(new SecretCollectionUnavailableException()));
    }

    [Fact]
    public void AFailureOfTheSecretsFileNamesTheFileProblem() =>
        Assert.Equal(
            "FUTO Backups could not use a file or folder on this computer. Details: Input/output error : '/home/sam/.local/state/futo-backups/secrets.json'",
            KeyringStore(new Named()).FailureMessage(new IOException("Input/output error : '/home/sam/.local/state/futo-backups/secrets.json'", 5)));

    [Theory]
    [InlineData(28)]
    [InlineData(122)]
    public void AFullDiskWhileMovingSecretsSaysToFreeUpSpace(int hresult) =>
        Assert.Equal(
            "This computer's disk is full. Free up some space, then try again.",
            KeyringStore(new Named()).FailureMessage(new IOException("No space left on device : '/home/sam/.local/state/futo-backups/.keyring-leftovers.json.0.tmp'", hresult)));

    [Fact]
    public void ASecretsFileTheUserCannotOpenSaysToCheckItsPermissions() =>
        Assert.Equal(
            "FUTO Backups was not allowed to use a file or folder. Check that your user account can open it, then try again. Details: Access to the path '/home/sam/.local/state/futo-backups/secrets.json' is denied.",
            KeyringStore(new Named()).FailureMessage(new UnauthorizedAccessException("Access to the path '/home/sam/.local/state/futo-backups/secrets.json' is denied.")));

    [Fact]
    public void ACorruptSecretsFileNamesTheFileProblem() =>
        Assert.Equal(
            "FUTO Backups could not use a file or folder on this computer. Details: '}' is invalid after a value.",
            KeyringStore(new Named()).FailureMessage(new JsonException("'}' is invalid after a value.")));

    [Fact]
    public void ABrowserThatFailsToOpenASignInLinkLogsOnlyItsHost() =>
        Assert.Equal("could not open a link to sign-in.example", GtkBrowser.LaunchFailure(new Uri("https://sam:secret@sign-in.example/device?user_code=WXYZ-2345#code")));

    [Theory]
    [InlineData(StandardFolder.Documents, "/home/sam/Dokumente")]
    [InlineData(StandardFolder.Downloads, "/home/sam/Downloads")]
    [InlineData(StandardFolder.Pictures, "/home/sam/Pictures")]
    [InlineData(StandardFolder.Desktop, "/home/sam/Desktop")]
    [InlineData(StandardFolder.Music, "/home/sam/Musik")]
    [InlineData(StandardFolder.Videos, "/home/sam/Videos")]
    public void KnownFoldersFollowTheXdgUserDirectories(StandardFolder folder, string expected)
    {
        var known = new LinuxKnownFolders("/home/sam", UserDirectories.Parse("/home/sam", "XDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\nXDG_MUSIC_DIR=\"$HOME/Musik\"\n"));

        Assert.Equal(expected, known.PathOf(folder));
        Assert.Equal("/home/sam", known.Home);
    }

    [Fact]
    public async Task OwnerConfirmationMapsTheHelpersAnswer()
    {
        Assert.Equal(OwnerCheck.Confirmed, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(true), "Show the recovery key", BackAtWindow));
        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(false), "Show the recovery key", BackAtWindow));
        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(_ => throw new SnapshotHelperUnavailableException("org.freedesktop.DBus.Error.ServiceUnknown", "no helper"), "Show the recovery key", BackAtWindow));
        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(_ => throw new SnapshotHelperRefusedException(SnapshotHelper.BusyError, "busy"), "Show the recovery key", BackAtWindow));
        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(_ => throw new SnapshotHelperLostException("gone"), "Show the recovery key", BackAtWindow));
    }

    [Fact]
    public async Task OwnerConfirmationPassesTheReasonOn()
    {
        string? reason = null;

        await OwnerConfirmation.CheckAsync(given =>
        {
            reason = given;
            return Task.FromResult(true);
        }, "Show the recovery key", BackAtWindow);

        Assert.Equal("Show the recovery key", reason);
    }

    [Fact]
    public async Task AnOwnerWhoDoesNotComeBackToTheWindowCountsAsDeclined()
    {
        var asked = 0;
        Task<bool> Away()
        {
            asked++;
            return Task.FromResult(false);
        }

        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(true), "Show the recovery key", Away));
        Assert.Equal(1, asked);
        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(false), "Show the recovery key", Away));
        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(_ => throw new SnapshotHelperLostException("gone"), "Show the recovery key", Away));
        Assert.Equal(1, asked);
    }

    [Theory]
    [InlineData(new[] { "eDP-1" }, false)]
    [InlineData(new[] { "eDP-1", "DP-3" }, true)]
    [InlineData(new[] { "LVDS-1", "DSI-1" }, false)]
    [InlineData(new[] { "HDMI-A-1" }, true)]
    [InlineData(new string[] { }, false)]
    public void AnyMonitorButABuiltInPanelIsAnExternalDisplay(string[] connectors, bool external)
    {
        var state = MachineStates.From(new MachineSnapshot(true, false, []), connectors);

        Assert.Equal(external, state.HasExternalDisplay);
    }

    [Fact]
    public void MachineStateCarriesPowerNetworkAndUsbDevices()
    {
        var state = MachineStates.From(new MachineSnapshot(false, true, [new AttachedUsbDevice(0x1234, 0xabcd, "Disk")]), [null]);

        Assert.False(state.OnPower);
        Assert.True(state.OnEthernet);
        Assert.False(state.HasExternalDisplay);
        Assert.Equal([new UsbDevice(0x1234, 0xabcd, "Disk")], state.UsbDevices);
    }

    private static Task<bool> BackAtWindow() => Task.FromResult(true);

    private static LinuxSecretStore KeyringStore(INamedSecrets keyring)
    {
        var unused = Path.Combine(Path.GetTempPath(), $"futo-unused-{Guid.NewGuid():N}");
        return new(new PreferredSecrets(true, keyring, new FileSecrets(Path.Combine(unused, "secrets.json")), new FileSecrets(Path.Combine(unused, "keyring-leftovers.json"))));
    }

    private sealed class Named : INamedSecrets
    {
        public Dictionary<string, string> Values { get; } = [];

        public string? Get(string name) => Values.GetValueOrDefault(name);

        public void Set(string name, string value) => Values[name] = value;

        public Task SetAsync(string name, string value, CancellationToken cancellationToken)
        {
            Set(name, value);
            return Task.CompletedTask;
        }

        public void Delete(string name) => Values.Remove(name);
    }
}
