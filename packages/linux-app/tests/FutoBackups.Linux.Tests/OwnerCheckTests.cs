using FutoBackups.Core.Models;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Platform;
using FutoBackups.Linux.Platform.Helper;
using FutoBackups.Linux.Platform.Keyring;

namespace FutoBackups.Linux.Tests;

public sealed class OwnerCheckTests
{
    private static string Reason => Text.KeyWantsToShow;

    public static TheoryData<string> CannotRun =>
    [
        SnapshotHelper.NoAgentError,
        "org.freedesktop.DBus.Error.ServiceUnknown",
        "org.freedesktop.DBus.Error.NameHasNoOwner",
        "org.freedesktop.DBus.Error.UnknownMethod",
        "org.freedesktop.DBus.Error.UnknownInterface",
        "org.freedesktop.DBus.Error.UnknownObject",
        "org.freedesktop.DBus.Error.Spawn.ExecFailed",
    ];

    public static TheoryData<Exception> CannotFinish =>
    [
        new SnapshotHelperUnavailableException(null, "The snapshot helper did not answer in time"),
        new SnapshotHelperUnavailableException("org.freedesktop.DBus.Error.NoReply", "no reply"),
        new SnapshotHelperUnavailableException(SnapshotHelper.FailedError, "failed"),
        new SnapshotHelperUnavailableException(SnapshotHelper.UnsupportedError, "the helper is stopping"),
        new SnapshotHelperRefusedException(SnapshotHelper.InvalidArgsError, "the reason is too long"),
        new SnapshotHelperLostException("gone"),
    ];

    [Theory]
    [MemberData(nameof(CannotRun))]
    public async Task ACheckThatCannotRunAsksFirstAndShowsTheKeyOnlyIfTheUserAgrees(string errorName)
    {
        var fallback = new Fallback(true);
        var back = new Back(true);

        Assert.Equal(OwnerCheck.Confirmed, await OwnerConfirmation.CheckAsync(Throws(new SnapshotHelperUnavailableException(errorName, "cannot run")), Reason, back.AtWindowAsync, fallback.AskAsync));
        Assert.Equal(1, fallback.Asked);
        Assert.Equal(1, back.Asked);

        var refusing = new Fallback(false);
        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(Throws(new SnapshotHelperUnavailableException(errorName, "cannot run")), Reason, back.AtWindowAsync, refusing.AskAsync));
        Assert.Equal(1, refusing.Asked);
    }

    [Fact]
    public async Task AnAcceptedFallbackKeepsTheKeyHiddenIfTheWindowLosesFocus()
    {
        var fallback = new Fallback(true);
        var noAgent = Throws(new SnapshotHelperUnavailableException(SnapshotHelper.NoAgentError, "cannot run"));

        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(noAgent, Reason, new Back(false).AtWindowAsync, fallback.AskAsync));
        Assert.Equal(1, fallback.Asked);
    }

    [Fact]
    public async Task AWorkingCheckStaysMandatoryAndADeclineNeverAsksOrShows()
    {
        var fallback = new Fallback(true);

        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(false), Reason, new Back(true).AtWindowAsync, fallback.AskAsync));
        Assert.Equal(OwnerCheck.Declined, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(true), Reason, new Back(false).AtWindowAsync, fallback.AskAsync));
        Assert.Equal(OwnerCheck.Confirmed, await OwnerConfirmation.CheckAsync(_ => Task.FromResult(true), Reason, new Back(true).AtWindowAsync, fallback.AskAsync));
        Assert.Equal(0, fallback.Asked);
    }

    [Theory]
    [MemberData(nameof(CannotFinish))]
    public async Task ACheckThatStartedButCouldNotFinishKeepsTheKeyProtected(Exception error)
    {
        var fallback = new Fallback(true);

        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(Throws(error), Reason, new Back(true).AtWindowAsync, fallback.AskAsync));
        Assert.Equal(0, fallback.Asked);
    }

    [Theory]
    [MemberData(nameof(CannotRun))]
    public async Task ChangingTheKeyRequiresTheOwnerCheck(string errorName)
    {
        var fallback = new Fallback(true);
        var unavailable = Throws(new SnapshotHelperUnavailableException(errorName, "cannot run"));

        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(unavailable, Text.KeyWantsToChange, new Back(true).AtWindowAsync, fallback.AskAsync));
        Assert.Equal(0, fallback.Asked);
    }

    [Theory]
    [MemberData(nameof(CannotRun))]
    public async Task WithoutAConfirmationToFallBackOnACheckThatCannotRunIsUnavailable(string errorName) =>
        Assert.Equal(OwnerCheck.Unavailable, await OwnerConfirmation.CheckAsync(Throws(new SnapshotHelperUnavailableException(errorName, "cannot run")), Reason, new Back(true).AtWindowAsync));

    [Fact]
    public void TheConfirmationSaysWhoCanAlreadyReadTheKeyWhereItIsStored()
    {
        Assert.Equal(new OwnerCheckWording(Text.KeyOwnerCheckMissingShowTitle, Text.KeyOwnerCheckMissingKeyring, Text.KeyShowAnyway), OwnerCheckAlert.For(SecretStorage.Keyring));
        Assert.Equal(new OwnerCheckWording(Text.KeyOwnerCheckMissingShowTitle, Text.KeyOwnerCheckMissingFile, Text.KeyShowAnyway), OwnerCheckAlert.For(SecretStorage.File));
        Assert.Contains("keyring", Text.KeyOwnerCheckMissingKeyring, StringComparison.Ordinal);
        Assert.Contains("futo-backups-helper", Text.KeyOwnerCheckMissingFile, StringComparison.Ordinal);
    }

    [Fact]
    public void TheChangeRecoveryKeyRowExplainsWhatAMissingHelperMeans()
    {
        Assert.Equal(Text.SettingsChangeKeyNoHelper, Pages.Settings.SecurityGroup.ChangeKeyHint(null));
        Assert.Equal(string.Empty, Pages.Settings.SecurityGroup.ChangeKeyHint("0.1.0"));
        Assert.Contains("futo-backups-helper", Text.SettingsChangeKeyNoHelper, StringComparison.Ordinal);
    }

    private static Func<string, Task<bool>> Throws(Exception error) => _ => Task.FromException<bool>(error);

    private sealed class Fallback(bool answer)
    {
        public int Asked { get; private set; }

        public Task<bool> AskAsync()
        {
            Asked++;
            return Task.FromResult(answer);
        }
    }

    private sealed class Back(bool answer)
    {
        public int Asked { get; private set; }

        public Task<bool> AtWindowAsync()
        {
            Asked++;
            return Task.FromResult(answer);
        }
    }
}
