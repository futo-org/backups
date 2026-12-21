using System.Globalization;
using System.Security.Authentication;

using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.State;

public class BackupRetryTests
{
    private static readonly DateTimeOffset Noon = DateTimeOffset.Parse("2026-12-15T12:00:00Z", CultureInfo.InvariantCulture);

    private static readonly string Unreachable = ErrorMessage.ResticText("Fatal: unable to open config file: dial tcp: lookup api.example: no such host", "FUTO Cloud");

    private static RunRecord Failure(string message, bool beforeReading = true) =>
        new() { StartedAt = Noon, FinishedAt = Noon, Status = BackupStatus.Failed, Message = message, FailedBeforeReading = beforeReading };

    [Fact]
    public void EachTryWaitsLongerThanTheOneBefore()
    {
        BackupRetry? retry = null;
        var now = Noon;
        var waits = new List<double>();
        while (BackupRetry.After(retry, Failure(Unreachable), Noon, Schedule.Daily(3, 0), now, TimeZoneInfo.Utc, BackupRetry.Delays) is { } next)
        {
            waits.Add((next.At - now).TotalMinutes);
            retry = next;
            now = next.At.AddSeconds(10);
        }

        Assert.Equal([2, 5, 10, 15, 20], waits);
        Assert.Equal(5, retry?.Attempt);
        Assert.Equal(Noon, retry?.Failure.StartedAt);
    }

    [Fact]
    public void AnotherFailureWithoutACleanupWarningKeepsTheEarlierWarning()
    {
        var failed = Failure(Unreachable) with { SnapshotCleanupWarning = "cleanup pending" };
        var first = BackupRetry.After(null, failed, Noon, Schedule.Hourly, Noon, TimeZoneInfo.Utc, BackupRetry.Delays);
        Assert.NotNull(first);

        var second = BackupRetry.After(first, Failure(Unreachable), first.At, Schedule.Hourly, first.At, TimeZoneInfo.Utc, BackupRetry.Delays);

        Assert.Equal(failed.SnapshotCleanupWarning, second?.Failure.SnapshotCleanupWarning);
    }

    [Fact]
    public void ItNeverTriesAgainOnceTheNextScheduledBackupIsDue()
    {
        var lastChance = BackupRetry.After(null, Failure(Unreachable), Noon, Schedule.Hourly, Noon.AddMinutes(57), TimeZoneInfo.Utc, BackupRetry.Delays);

        Assert.Equal(Noon.AddMinutes(59), lastChance?.At);
        Assert.Equal(Noon.AddHours(1), lastChance?.NotAfter);
        Assert.Null(BackupRetry.After(null, Failure(Unreachable), Noon, Schedule.Hourly, Noon.AddMinutes(58), TimeZoneInfo.Utc, BackupRetry.Delays));
        Assert.Null(BackupRetry.After(lastChance, Failure(Unreachable), Noon, Schedule.Hourly, Noon.AddMinutes(59), TimeZoneInfo.Utc, BackupRetry.Delays));
    }

    public static TheoryData<string, bool> ResticFailures => new()
    {
        { "Fatal: unable to open config file: dial tcp: lookup api.example: no such host", true },
        { "Fatal: unable to open config file: unexpected HTTP response (503)", true },
        { "Fatal: unable to open config file: unexpected HTTP response (502)", true },
        { "Fatal: unable to open config file: unexpected HTTP response (500)", true },
        { "Fatal: unable to open config file: unexpected HTTP response (429)", true },
        { "Fatal: unexpected HTTP response (401): 401 Unauthorized", false },
        { "Fatal: unable to open config file: unexpected HTTP response (404)", false },
        { "Fatal: wrong password or no key found", false },
    };

    [Theory]
    [MemberData(nameof(ResticFailures))]
    public void OnlyANetworkOrServerOutageIsTriedAgain(string restic, bool retried)
    {
        var failure = Failure(ErrorMessage.ResticText(restic, "FUTO Cloud"));

        Assert.Equal(retried, BackupRetry.After(null, failure, Noon, Schedule.Daily(3, 0), Noon, TimeZoneInfo.Utc, BackupRetry.Delays) is not null);
    }

    [Fact]
    public void AnOutageBeforeOrAfterReadingIsRetriedUnlessCancelled()
    {
        Assert.True(BackupRetry.IsWorthRetrying(Failure(Unreachable)));
        Assert.True(BackupRetry.IsWorthRetrying(Failure(Unreachable, beforeReading: false)));
        Assert.False(BackupRetry.IsWorthRetrying(Failure(Unreachable) with { Status = BackupStatus.Cancelled }));
    }

    [Fact]
    public void AServerThatCannotBeFoundBeforeResticStartsIsTriedAgain()
    {
        var message = ErrorMessage.Text(new HttpRequestException(HttpRequestError.NameResolutionError), "FUTO Cloud");

        Assert.True(BackupRetry.IsWorthRetrying(Failure(message!)));
    }

    [Fact]
    public void ACertificateProblemIsNotTriedAgain()
    {
        var message = ErrorMessage.Text(new AuthenticationException("The remote certificate is invalid."), "FUTO Cloud");

        Assert.False(BackupRetry.IsWorthRetrying(Failure(message!)));
    }
}
