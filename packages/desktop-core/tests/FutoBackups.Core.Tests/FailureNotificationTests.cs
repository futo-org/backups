using System.ComponentModel;
using System.Globalization;
using System.Net.Http;
using System.Net.Sockets;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.YuccaApi;

namespace FutoBackups.Core.Tests;

public class FailureNotificationTests
{
    private const string Server = "futo.cloud";

    [Theory]
    [InlineData(true, true, false, false, "Post")]
    [InlineData(false, true, false, false, "Nothing")]
    [InlineData(true, false, false, false, "Nothing")]
    [InlineData(true, true, true, false, "Nothing")]
    [InlineData(true, true, false, true, "Nothing")]
    public void AScheduledFailurePostsOncePerStreak(bool scheduled, bool notifies, bool streakNotified, bool pending, string expected) =>
        Assert.Equal(expected, FailureNoticeStep.After(new BackupRunOutcome.Failed(BackupFailureReason.Other), scheduled, notifies, streakNotified, pending).GetType().Name);

    [Fact]
    public void ASuccessEndsANotifiedStreak()
    {
        Assert.IsType<FailureNoticeStep.EndStreak>(FailureNoticeStep.After(new BackupRunOutcome.Succeeded(), true, true, true, false));
        Assert.IsType<FailureNoticeStep.Nothing>(FailureNoticeStep.After(new BackupRunOutcome.Succeeded(), true, true, false, false));
        Assert.IsType<FailureNoticeStep.Nothing>(FailureNoticeStep.After(new BackupRunOutcome.Stopped(), true, true, true, false));
    }

    [Fact]
    public void ATimedOutRequestIsAFailureButACancellationIsAStop()
    {
        Assert.IsType<BackupRunOutcome.Failed>(BackupRunOutcome.From(new TaskCanceledException("The request timed out.", new TimeoutException())));
        Assert.IsType<BackupRunOutcome.Stopped>(BackupRunOutcome.From(new OperationCanceledException()));
    }

    [Fact]
    public void SignedOutAndMissingKeyAreNamedInTheNotification()
    {
        var now = DateTimeOffset.Now;
        Assert.Contains("sign in again", FailureNotice.For(BackupFailureReason.SignedOut, "FUTO Cloud", null, now).Body);
        Assert.Contains("enter the key again", FailureNotice.For(BackupFailureReason.MissingRecoveryKey, "FUTO Cloud", null, now).Body);
        Assert.Contains("try again soon", FailureNotice.For(BackupFailureReason.Unreachable, "FUTO Cloud", now.AddMinutes(-1), now).Body);
    }

    [Fact]
    public void ServerAndLocalFailuresNameTheirCauseThenSayWhenItTriesAgain()
    {
        var now = DateTimeOffset.Now;
        var retryAt = now.AddHours(1);
        var retry = FailureNotice.RetrySentence(retryAt, now);
        var server = string.Format(CultureInfo.CurrentCulture, Text.NotificationServerProblem, "FUTO Cloud");

        Assert.Contains("FUTO Cloud", server, StringComparison.Ordinal);
        Assert.Equal($"{server} {retry}", FailureNotice.For(BackupFailureReason.Server, "FUTO Cloud", retryAt, now).Body);
        Assert.Equal($"{Text.NotificationLocalProblem} {retry}", FailureNotice.For(BackupFailureReason.Local, "FUTO Cloud", retryAt, now).Body);
        Assert.Equal(server, FailureNotice.For(BackupFailureReason.Server, "FUTO Cloud", null, now).Body);
    }

    [Fact]
    public void EveryCauseHasItsOwnFirstSentence()
    {
        var reasons = Enum.GetValues<BackupFailureReason>();

        var bodies = reasons.Select(reason => FailureNotice.For(reason, "FUTO Cloud", null, DateTimeOffset.Now).Body).Distinct();

        Assert.Equal(reasons.Length, bodies.Count());
    }

    private static YuccaApiException ApiError(int status) => new("error", status, null, new Dictionary<string, IEnumerable<string>>(), null);

    private static string Shown(Exception error) => ErrorMessage.Text(error, Server)!;

    public static TheoryData<string, BackupFailureReason> ShownMessages => new()
    {
        { ErrorMessage.SessionExpired, BackupFailureReason.SignedOut },
        { Text.ErrorNotSignedIn, BackupFailureReason.SignedOut },
        { Text.ErrorMissingKey, BackupFailureReason.MissingRecoveryKey },
        { ConnectionFailure.Unreachable.Message(Server), BackupFailureReason.Unreachable },
        { ConnectionFailure.Offline.Message(Server), BackupFailureReason.Unreachable },
        { ConnectionFailure.Insecure.Message(Server), BackupFailureReason.Unreachable },
        { ConnectionFailure.Unavailable.Message(Server), BackupFailureReason.Server },
        { ErrorMessage.ResticText("Fatal: dial tcp 1.2.3.4:443: connect: connection refused", Server), BackupFailureReason.Unreachable },
        { ErrorMessage.ResticText("Fatal: unable to open config file: unexpected HTTP response (503): 503 Service Unavailable", Server), BackupFailureReason.Server },
        { ErrorMessage.ResticText("Fatal: unable to open config file: unexpected HTTP response (502): 502 Bad Gateway", Server), BackupFailureReason.Unreachable },
        { ErrorMessage.ResticText("Fatal: unable to open config file: unexpected HTTP response (500): 500 Internal Server Error", Server), BackupFailureReason.Server },
        { ErrorMessage.ResticText("Fatal: unexpected HTTP response (404): 404 Not Found", Server), BackupFailureReason.Server },
        { Shown(ApiError(503)), BackupFailureReason.Server },
        { Shown(ApiError(502)), BackupFailureReason.Server },
        { Shown(ApiError(404)), BackupFailureReason.Server },
        { Shown(new UnexpectedResponseException("detail")), BackupFailureReason.Server },
        { Shown(new HttpRequestException(HttpRequestError.InvalidResponse, "Received an invalid status code: '2x0'.")), BackupFailureReason.Server },
        { Shown(new HttpIOException(HttpRequestError.ResponseEnded, "The response ended prematurely.")), BackupFailureReason.Server },
        { Shown(new DiscoveryException(DiscoveryProblem.NotAServer, "no discovery document at https://futo.cloud/")), BackupFailureReason.Server },
        { Shown(new DiscoveryException(DiscoveryProblem.Insecure, "meta_url http://futo.cloud/ must use https")), BackupFailureReason.Server },
        { ErrorMessage.ResticText("Fatal: open repository: write /home/me/.cache/restic/x: no space left on device", Server), BackupFailureReason.Local },
        { ErrorMessage.ResticText("Fatal: open /home/me/notes.txt: permission denied", Server), BackupFailureReason.Local },
        { Shown(new IOException("disk full", unchecked((int)0x80070070))), BackupFailureReason.Local },
        { Shown(new UnauthorizedAccessException("Access to the path is denied.")), BackupFailureReason.Local },
        { Shown(new IOException("The process cannot access the file.")), BackupFailureReason.Local },
        { Shown(new ResticProxyException("no socket")), BackupFailureReason.Local },
        { string.Format(CultureInfo.CurrentCulture, Text.DiskSnapshotCreateFailed, "the helper refused"), BackupFailureReason.Local },
        { Text.DiskSnapshotLost, BackupFailureReason.Local },
        { Text.DiskSnapshotBusy, BackupFailureReason.Local },
        { ErrorMessage.ResticText("Fatal: repository is locked", Server), BackupFailureReason.Other },
    };

    [Theory]
    [MemberData(nameof(ShownMessages))]
    public void TheMessageABackupFailedWithMapsToItsCause(string message, BackupFailureReason reason) =>
        Assert.Equal(reason, BackupFailureReasons.FromMessage(message));

    [Fact]
    public void ARunThatFailedBecauseTheSnapshotHelperWasBusyHasALocalCause() =>
        Assert.Equal(new BackupRunOutcome.Failed(BackupFailureReason.Local),
            BackupRunOutcome.From(new RunRecord { Status = BackupStatus.Failed, Message = Text.DiskSnapshotBusy }));

    [Theory]
    [InlineData("Fatal: unexpected HTTP response (401): 401 Unauthorized", BackupFailureReason.SignedOut)]
    [InlineData("dial tcp 1.2.3.4:443: connectex: No connection could be made because the target machine actively refused it.", BackupFailureReason.Unreachable)]
    [InlineData("Fatal: unexpected HTTP response (502): 502 Bad Gateway", BackupFailureReason.Unreachable)]
    [InlineData("Fatal: unable to open config file: unexpected HTTP response (503): 503 Service Unavailable", BackupFailureReason.Server)]
    [InlineData("Fatal: unexpected HTTP response (500): 500 Internal Server Error", BackupFailureReason.Server)]
    [InlineData("Fatal: unexpected HTTP response (404): 404 Not Found", BackupFailureReason.Server)]
    [InlineData("Fatal: open repository: write C:\\cache\\x: There is not enough space on the disk.", BackupFailureReason.Local)]
    [InlineData("Fatal: repository is locked", BackupFailureReason.Other)]
    public void ResticOutputMapsToItsCause(string message, BackupFailureReason reason) =>
        Assert.Equal(reason, BackupFailureReasons.FromMessage(message));

    public static TheoryData<Exception, BackupFailureReason> Failures => new()
    {
        { ApiError(401), BackupFailureReason.SignedOut },
        { new HttpRequestException(HttpRequestError.ConnectionError, "refused"), BackupFailureReason.Unreachable },
        { new IOException("Unable to read data from the transport connection.", new SocketException((int)SocketError.ConnectionReset)), BackupFailureReason.Unreachable },
        { ApiError(500), BackupFailureReason.Server },
        { ApiError(503), BackupFailureReason.Server },
        { ApiError(404), BackupFailureReason.Server },
        { ApiError(200), BackupFailureReason.Server },
        { new UnexpectedResponseException("detail"), BackupFailureReason.Server },
        { new DiscoveryException(DiscoveryProblem.NotAServer, "no discovery document"), BackupFailureReason.Server },
        { new HttpRequestException(HttpRequestError.InvalidResponse, "Received an invalid status code: '2x0'."), BackupFailureReason.Server },
        { new HttpIOException(HttpRequestError.ResponseEnded, "The response ended prematurely."), BackupFailureReason.Server },
        { new HttpRequestException(HttpRequestError.ResponseEnded, "Error while copying content to a stream.", new HttpIOException(HttpRequestError.ResponseEnded, "x")), BackupFailureReason.Server },
        { new HttpIOException(HttpRequestError.ResponseEnded, "x", new SocketException((int)SocketError.ConnectionReset)), BackupFailureReason.Unreachable },
        { new EngineException(EngineError.Restic, "Fatal: unexpected HTTP response (503): 503 Service Unavailable"), BackupFailureReason.Server },
        { new EngineException(EngineError.Restic, "Fatal: unexpected HTTP response (500): 500 Internal Server Error"), BackupFailureReason.Server },
        { new IOException("disk full", unchecked((int)0x80070070)), BackupFailureReason.Local },
        { new UnauthorizedAccessException("denied"), BackupFailureReason.Local },
        { new Win32Exception(2), BackupFailureReason.Local },
        { new ResticProxyException("no socket"), BackupFailureReason.Local },
        { new EngineException(EngineError.Restic, "Fatal: open repository: no space left on device"), BackupFailureReason.Local },
        { new InvalidOperationException("Something else."), BackupFailureReason.Other },
    };

    [Theory]
    [MemberData(nameof(Failures))]
    public void AFailureMapsToItsCauseByItsType(Exception error, BackupFailureReason reason) =>
        Assert.Equal(reason, BackupFailureReasons.From(error));
}
