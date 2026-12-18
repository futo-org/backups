using System.ComponentModel;
using System.Net.Sockets;
using System.Security.Authentication;

using FutoBackups.Core.Engine;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests;

public class ErrorMessageTests
{
    private const string Server = "futo.cloud";

    [Theory]
    [InlineData("Fatal: unable to open config file: unexpected HTTP response (500): 500 Internal Server Error", "The server returned an error (HTTP 500). Try again later.")]
    [InlineData("Fatal: unexpected HTTP response (429): 429 Too Many Requests", "The server returned an error (HTTP 429). Try again later.")]
    [InlineData("Fatal: unexpected HTTP response (404): 404 Not Found", "The server returned an error (HTTP 404). Try again, or contact FUTO support if it keeps happening.")]
    [InlineData("Fatal: open repository: write C:\\cache\\x: There is not enough space on the disk.", "This PC's disk is full. Free up some space, then try again.")]
    [InlineData("Fatal: unable to save snapshot: write /home/sam/.cache/restic/x: no space left on device", "This PC's disk is full. Free up some space, then try again.")]
    [InlineData("Fatal: unable to save snapshot: write /home/sam/.cache/restic/x: disk quota exceeded", "This PC's disk is full. Free up some space, then try again.")]
    public void ResticErrorsBecomePlainMessages(string restic, string expected)
    {
        Assert.Equal(expected, ErrorMessage.ResticText(restic, Server));
    }

    [Fact]
    public void ResticRejectingTheTokenReadsAsAnExpiredSession()
    {
        Assert.Equal(ErrorMessage.SessionExpired, ErrorMessage.ResticText("Fatal: unexpected HTTP response (401): 401 Unauthorized", Server));
    }

    [Theory]
    [InlineData(ConnectionFailure.Unreachable, true)]
    [InlineData(ConnectionFailure.Unavailable, false)]
    [InlineData(ConnectionFailure.Offline, true)]
    [InlineData(ConnectionFailure.Insecure, false)]
    public void OnlyFailuresToReachTheServerMeanOffline(ConnectionFailure failure, bool offline)
    {
        Assert.Equal(offline, ConnectionFailures.IsOffline(failure.Message(Server)));
        Assert.False(ConnectionFailures.IsOffline("Disk full"));
        Assert.False(ConnectionFailures.IsOffline(null));
    }

    [Fact]
    public void ResticNetworkFailuresReadAsCouldNotConnect()
    {
        Assert.Equal(ConnectionFailure.Unreachable.Message(Server), ErrorMessage.ResticText("Fatal: dial tcp 127.0.0.1:443: connectex: No connection could be made", Server));
    }

    [Fact]
    public void AnUnrecognisedResticErrorKeepsItsDetailAfterThePlainMessage()
    {
        var text = ErrorMessage.ResticText("Fatal: wrong password or no key found", Server);

        Assert.StartsWith("FUTO Backups ran into a problem.", text);
        Assert.EndsWith("Details: Fatal: wrong password or no key found", text);
    }

    [Fact]
    public void LocalFileErrorsSayWhatToDoAndKeepTheDetail()
    {
        Assert.Equal("This PC's disk is full. Free up some space, then try again.", ErrorMessage.Text(new IOException("disk full", unchecked((int)0x80070070)), Server));
        Assert.Equal("This PC's disk is full. Free up some space, then try again.", ErrorMessage.Text(new IOException("handle disk full", unchecked((int)0x80070027)), Server));
        Assert.EndsWith("Details: Access to the path is denied.", ErrorMessage.Text(new UnauthorizedAccessException("Access to the path is denied."), Server));
        Assert.StartsWith("FUTO Backups could not use a file or folder on this PC.", ErrorMessage.Text(new Win32Exception(2), Server));
    }

    [Fact]
    public void AnS3CheckFailingCertificateVerificationPointsToTheToggle()
    {
        var unverified = new HttpRequestException("The SSL connection could not be established.", new AuthenticationException("The remote certificate is invalid."));

        Assert.Equal("The storage's certificate could not be verified. If it is self-signed, turn on Don't verify the certificate.", ErrorMessage.S3CheckText(unverified, Server));
        Assert.Equal(ConnectionFailure.Insecure.Message(Server), ErrorMessage.Text(unverified, Server));
        Assert.Equal("The storage did not accept the access key. Check the access key ID and secret access key.", ErrorMessage.S3CheckText(new S3Exception(S3Error.AccessDenied, 403), Server));
        Assert.Equal(ConnectionFailure.Unreachable.Message(Server), ErrorMessage.S3CheckText(new HttpRequestException(HttpRequestError.ConnectionError, "refused", new SocketException(10061)), Server));
    }

    [Theory]
    [InlineData(28, "Auf dem Gerät ist kein Speicherplatz mehr verfügbar : '/home/sam/.config/futo-backups/config.json'")]
    [InlineData(122, "Disk quota exceeded : '/home/sam/Restored/photo.jpg'")]
    public void ALinuxFullDiskOrQuotaSaysTheDiskIsFullInAnyLanguage(int errno, string translated)
    {
        Assert.Equal("This PC's disk is full. Free up some space, then try again.", ErrorMessage.Text(new IOException(translated, errno), Server));
    }

    [Fact]
    public void CopyingAFileOntoAFullLinuxDiskSaysTheDiskIsFull()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Only Linux has /dev/full, a device that is always full.");
        var source = Path.Combine(Directory.CreateTempSubdirectory("futo-full-").FullName, "file");
        File.WriteAllBytes(source, new byte[256 * 1024]);
        try
        {
            var error = Assert.Throws<IOException>(() =>
            {
                using var from = File.OpenRead(source);
                using var to = File.OpenWrite("/dev/full");
                from.CopyTo(to);
            });

            Assert.Equal("This PC's disk is full. Free up some space, then try again.", ErrorMessage.Text(error, Server));
        }
        finally
        {
            Directory.Delete(Path.GetDirectoryName(source)!, true);
        }
    }

    [Fact]
    public void AnUnrecognisedErrorSaysWhatToDoAndKeepsItsDetail()
    {
        Assert.Equal(
            "FUTO Backups ran into a problem. Try again, or contact FUTO support if it keeps happening. Details: Operation is not valid due to the current state of the object.",
            ErrorMessage.Text(new InvalidOperationException(), Server));
        Assert.Equal(
            "FUTO Backups ran into a problem. Try again, or contact FUTO support if it keeps happening. Details: org.freedesktop.DBus.Error.NoReply: Did not receive a reply",
            ErrorMessage.Text(new InvalidOperationException("org.freedesktop.DBus.Error.NoReply: Did not receive a reply"), Server));
    }

    [Fact]
    public void CoreErrorsThatAreAlreadyPlainPassThroughUnchanged()
    {
        Assert.Equal("The backup did not accept the new recovery key. Your current recovery key still works. Try again.", ErrorMessage.Text(new KeyRotationException(KeyRotationError.NewKeyRejected), Server));
        Assert.Equal(new InvalidMasterKeyException().Message, ErrorMessage.Text(new InvalidMasterKeyException(), Server));
        Assert.Equal(new BackupDeletionException(BackupDeletionError.TimedOut).Message, ErrorMessage.Text(new BackupDeletionException(BackupDeletionError.TimedOut), Server));
        Assert.Equal("Setup incomplete", ErrorMessage.Text(new PlainMessageException("Setup incomplete"), Server));
        Assert.Equal("The keyring is locked. Unlock it.", ErrorMessage.Text(new SecretStoreException("The keyring is locked. Unlock it.", new SocketException(111)), Server));
    }

    private static YuccaApiException ApiError(int status) => new("error", status, null, new Dictionary<string, IEnumerable<string>>(), null);

    [Fact]
    public void ApiErrorsSayWhatHappenedOnTheServer()
    {
        Assert.Equal(ErrorMessage.SessionExpired, ErrorMessage.Text(ApiError(401), Server));
        Assert.Equal("The server returned an error (HTTP 503). Try again later.", ErrorMessage.Text(ApiError(503), Server));
        Assert.Equal(ConnectionFailure.Unavailable.Message(Server), ErrorMessage.ResticText("Fatal: unable to open config file: unexpected HTTP response (503): 503 Service Unavailable", Server));
        Assert.Equal("The server returned an error (HTTP 404). Try again, or contact FUTO support if it keeps happening.", ErrorMessage.Text(ApiError(404), Server));
        Assert.Equal("FUTO Backups could not read the response from the server. Try again later.", ErrorMessage.Text(ApiError(200), Server));
        Assert.True(ErrorMessage.SignsOut(ApiError(401)));
        Assert.False(ErrorMessage.SignsOut(ApiError(500)));
    }

    public static TheoryData<Exception> UnreadableResponses => new()
    {
        new HttpRequestException(HttpRequestError.InvalidResponse, "Received an invalid status code: '2x0'."),
        new HttpIOException(HttpRequestError.ResponseEnded, "The response ended prematurely."),
    };

    [Theory]
    [MemberData(nameof(UnreadableResponses))]
    public void AResponseThatCannotBeReadSaysSoAndIsNotALocalProblem(Exception error)
    {
        var text = ErrorMessage.Text(error, Server)!;

        Assert.Equal(Text.ErrorCouldNotReadResponse, text);
        Assert.False(ErrorMessage.IsFormattedFrom(text, Text.ErrorLocalProblem));
    }

    [Fact]
    public void DiscoveryProblemsSayWhatIsWrongWithTheAddress()
    {
        Assert.Equal("The server address must use HTTPS.", ErrorMessage.Text(new DiscoveryException(DiscoveryProblem.Insecure, "detail"), Server));
        Assert.Equal("The server address is not a FUTO Backups server. Make sure that the address is correct.", ErrorMessage.Text(new DiscoveryException(DiscoveryProblem.NotAServer, "detail"), Server));
        Assert.Equal("FUTO Backups could not read the response from the server. Try again later.", ErrorMessage.Text(new UnexpectedResponseException("detail"), Server));
    }

    [Theory]
    [InlineData("EXPIRED", "expired")]
    [InlineData("ACCESS_DENIED", "declined")]
    [InlineData("WRONG_ACCOUNT", "different account")]
    [InlineData("FEATURE_NOT_ENABLED", "not enabled")]
    [InlineData("UNSUPPORTED_CONNECTION_TYPE", "does not support")]
    [InlineData("UNKNOWN", "could not finish")]
    [InlineData("SOMETHING_NEW", "Sign-in failed")]
    public void EverySignInFailureHasItsOwnMessageWithANextStep(string reason, string expected)
    {
        var text = ErrorMessage.Text(new DeviceLoginException(reason), Server);

        Assert.Contains(expected, text, StringComparison.Ordinal);
        Assert.Matches("(?i)(try again|contact FUTO support)", text);
    }
}
