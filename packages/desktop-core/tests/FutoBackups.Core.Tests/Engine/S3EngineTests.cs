using FutoBackups.Core.Engine;
using FutoBackups.Core.S3;
using FutoBackups.Core.State;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Core.Tests.Engine;

public class S3EngineTests
{
    private const string NewRepositoryId = "3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b";
    private static readonly string Summary = """{"message_type":"summary","files_new":3,"data_added":1200,"total_files_processed":10,"total_bytes_processed":5000,"snapshot_id":"abc123"}""";

    private static EngineFixture S3Fixture(DesktopPlatform? platform = null)
    {
        var fixture = new EngineFixture(platform: platform);
        fixture.UseS3();
        fixture.Restic.Handler = (invocation, onLine, _) =>
        {
            if (invocation.Arguments[0] == "backup")
            {
                onLine!("""{"message_type":"status","percent_done":0.5,"total_bytes":10,"bytes_done":5}""");
                onLine(Summary);
            }

            return Task.FromResult(new ResticResult(0, invocation.Arguments[0] == "stats" ? """{"total_size":4242}""" : string.Empty, string.Empty));
        };
        return fixture;
    }

    private static string? ArgumentAfter(ResticInvocation invocation, string flag)
    {
        var index = invocation.Arguments.ToList().IndexOf(flag);
        return index < 0 ? null : invocation.Arguments[index + 1];
    }

    [Fact]
    public async Task AnS3BackupSkipsTheProxyAndEveryFutoReport()
    {
        var fixture = S3Fixture();
        var activities = new List<EngineActivity>();

        var record = (await fixture.Engine.BackupAsync(EngineFixture.S3Config, (_, activity) => activities.Add(activity), cancellation: TestContext.Current.CancellationToken)).Combined;
        await fixture.Engine.FlushOutboxAsync();

        Assert.Equal(BackupStatus.Complete, record.Status);
        Assert.Equal(0, fixture.Proxy.Started);
        Assert.Empty(fixture.ApiTokens);
        Assert.Empty(fixture.Api.Calls);
        Assert.Empty(fixture.Api.Logs);
        Assert.Equal(["version", "unlock", "backup", "forget"], fixture.Restic.Commands);
        var backingUp = Assert.IsType<EngineActivity.BackingUp>(activities.First(activity => activity is EngineActivity.BackingUp));
        Assert.Null(backingUp.Speed);
    }

    [Fact]
    public async Task AnS3SessionPointsResticAtTheBucketWithKeysInItsEnvironment()
    {
        var fixture = S3Fixture();

        await fixture.Engine.BackupAsync(EngineFixture.S3Config, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        var backup = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup");
        Assert.Equal("s3:https://s3.example.com/bucket/backups/repo-1", backup.Environment["RESTIC_REPOSITORY"]);
        Assert.Equal("AKIDEXAMPLE", backup.Environment["AWS_ACCESS_KEY_ID"]);
        Assert.Equal("s3-secret", backup.Environment["AWS_SECRET_ACCESS_KEY"]);
        Assert.Equal("eu-central-1", backup.Environment["AWS_DEFAULT_REGION"]);
        Assert.Equal("s3.connections=5", ArgumentAfter(backup, "--option"));
        Assert.Null(ArgumentAfter(backup, "--pack-size"));
        Assert.DoesNotContain(backup.Arguments, argument => argument.Contains("s3-secret", StringComparison.Ordinal));
        Assert.Empty(fixture.S3Clients);
    }

    [Fact]
    public async Task EveryResticCommandSkipsCertificateVerificationOnlyWhenTheStorageAsks()
    {
        var verifying = S3Fixture();
        var unverified = S3Fixture();

        await verifying.Engine.BackupAsync(EngineFixture.S3Config, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);
        await unverified.Engine.BackupAsync(EngineFixture.S3Config with { S3 = EngineFixture.S3Storage with { InsecureTls = true } }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.All(verifying.Restic.Invocations, invocation => Assert.DoesNotContain("--insecure-tls", invocation.Arguments));
        Assert.Equal(["unlock", "backup", "forget"], unverified.Restic.Invocations.Where(invocation => invocation.Arguments.Contains("--insecure-tls")).Select(invocation => invocation.Arguments[0]));
    }

    [Fact]
    public async Task ChosenUploadConnectionsApplyToS3()
    {
        var fixture = S3Fixture();

        await fixture.Engine.BackupAsync(EngineFixture.S3Config with { UploadConnections = 12 }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal("s3.connections=12", ArgumentAfter(fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup"), "--option"));
    }

    [Theory]
    [InlineData("", "512")]
    [InlineData("13:00-14:00", "512")]
    [InlineData("11:00-13:00", null)]
    [InlineData("22:00-12:30", null)]
    [InlineData("08:00-08:00", null)]
    public async Task TheUploadLimitAppliesOutsideQuietHoursAtSessionStart(string quietHours, string? expected)
    {
        var fixture = S3Fixture();

        await fixture.Engine.BackupAsync(EngineFixture.S3Config with { Throttle = new Throttle(512 * 1024, quietHours) }, (_, _) => { }, cancellation: TestContext.Current.CancellationToken);

        Assert.Equal(expected, ArgumentAfter(fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "backup"), "--limit-upload"));
    }

    [Fact]
    public void AnUploadLimitBelowOneKibibyteStillLimits() => Assert.Equal(1, BackupEngine.UploadLimitKiB(new Throttle(100), new DateTime(2026, 11, 25, 12, 0, 0)));

    [Fact]
    public async Task ANewS3RepositoryIsInitialisedThenNamedInTheBucket()
    {
        var fixture = S3Fixture();

        var id = await fixture.Engine.EnsureRepositoryAsync(EngineFixture.S3Config with { RepositoryId = null }, TestContext.Current.CancellationToken);

        Assert.Equal(NewRepositoryId, id);
        var init = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "init");
        Assert.Equal($"s3:https://s3.example.com/bucket/backups/{NewRepositoryId}", init.Environment["RESTIC_REPOSITORY"]);
        Assert.Equal([$"metadata {NewRepositoryId} test-pc windows"], fixture.S3.Calls);
        Assert.Empty(fixture.Api.Calls);
    }

    [Fact]
    public async Task AFailedInitWritesNoMetadata()
    {
        var fixture = S3Fixture();
        fixture.Restic.Handler = (_, _, _) => Task.FromResult(new ResticResult(1, string.Empty, "Fatal: create repository failed"));

        await Assert.ThrowsAsync<EngineException>(() => fixture.Engine.EnsureRepositoryAsync(EngineFixture.S3Config with { RepositoryId = null }, TestContext.Current.CancellationToken));

        Assert.Empty(fixture.S3.Calls);
    }

    [Fact]
    public async Task OnlyThisPlatformsBackupsInTheBucketAreOffered()
    {
        var fixture = S3Fixture();
        fixture.S3.Repositories.AddRange([new S3Repository("a", "test-pc", "windows"), new S3Repository("b", "mac", "macos"), new S3Repository("c", null, null)]);

        var offered = await fixture.Engine.SetUpRepositoryAsync(EngineFixture.S3Config with { RepositoryId = null }, true, TestContext.Current.CancellationToken);
        var all = await fixture.Engine.RepositoriesAsync(EngineFixture.S3Config, TestContext.Current.CancellationToken);

        var choose = Assert.IsType<RepositorySetup.ChooseExisting>(offered);
        Assert.Equal(["a"], choose.Repositories.Select(repository => repository.Id));
        Assert.Equal(["test-pc", "mac", "c"], all.Select(repository => repository.Name));
    }

    [Fact]
    public async Task SchedulesForS3RepositoriesAreNeverReported()
    {
        var fixture = S3Fixture();
        fixture.Secrets.Set(SecretKey.AccessToken, "token");

        await fixture.Engine.ReportScheduleAsync(EngineFixture.S3Config, TimeZoneInfo.Utc, TestContext.Current.CancellationToken);

        Assert.Empty(fixture.Api.Schedules);
        Assert.Empty(fixture.ApiTokens);
    }

    [Fact]
    public async Task SnapshotsAndRestoresOnS3NeedNoSignIn()
    {
        var fixture = S3Fixture(DesktopPlatform.Current);
        fixture.Restic.Handler = (_, _, _) => Task.FromResult(new ResticResult(0, "[]", string.Empty));

        var target = Directory.CreateTempSubdirectory("futo-restore-").FullName;
        var (documents, tree) = OperatingSystem.IsWindows() ? (@"C:\Users\test\Documents", "/C/Users/test/Documents") : ("/home/test/Documents", "/home/test/Documents");
        var items = RestorePlan.Items([documents], target, PathStyle.Current);

        var snapshots = await fixture.Engine.SnapshotsAsync(EngineFixture.S3Config, TestContext.Current.CancellationToken);
        var restored = await fixture.Engine.RestoreAsync(EngineFixture.S3Config, "snap", items, _ => { }, cancellation: TestContext.Current.CancellationToken);
        await fixture.Engine.FlushOutboxAsync();
        Directory.Delete(target, true);

        Assert.Empty(snapshots);
        Assert.Equal([Path.Combine(target, "Documents")], restored);
        var restore = fixture.Restic.Invocations.Single(invocation => invocation.Arguments[0] == "restore");
        Assert.Equal($"snap:{tree}", restore.Arguments[^1]);
        Assert.Equal(EngineFixture.S3Storage.ResticRepository(EngineFixture.S3Config.RepositoryId!), restore.Environment["RESTIC_REPOSITORY"]);
        Assert.Equal("AKIDEXAMPLE", restore.Environment["AWS_ACCESS_KEY_ID"]);
        Assert.Empty(fixture.ApiTokens);
        Assert.Equal(0, fixture.Proxy.Started);
    }

    [Fact]
    public async Task AMissingSecretAccessKeyFailsTheS3BackupBeforeResticStarts()
    {
        var fixture = S3Fixture();
        fixture.Secrets.Delete(SecretKey.S3SecretAccessKey);

        var record = (await fixture.Engine.BackupAsync(EngineFixture.S3Config, (_, _) => { }, cancellation: TestContext.Current.CancellationToken)).Combined;

        Assert.Equal(BackupStatus.Failed, record.Status);
        Assert.Equal("The secret access key for your storage is missing. Enter it again in Settings.", record.Message);
        Assert.Empty(fixture.Restic.Invocations);
    }

    [Fact]
    public async Task DeletingAnS3BackupRemovesItsFolderAndRenamingWritesItsMetadata()
    {
        var fixture = S3Fixture();

        await fixture.Engine.DeleteS3RepositoryAsync(EngineFixture.S3Config, TestContext.Current.CancellationToken);
        var renamed = await fixture.Engine.RenameS3RepositoryAsync(EngineFixture.S3Config, "Desk", TestContext.Current.CancellationToken);

        Assert.Equal(["delete repo-1", "metadata repo-1 Desk windows"], fixture.S3.Calls);
        Assert.Equal("Desk", renamed.Name);
    }

    [Fact]
    public async Task CheckingSettingsUsesTheEnteredSecret()
    {
        var fixture = S3Fixture();
        var storage = EngineFixture.S3Storage with { Bucket = "other" };

        await fixture.Engine.CheckS3Async(storage, "entered", TestContext.Current.CancellationToken);

        Assert.Equal([(storage, "entered")], fixture.S3Clients);
        Assert.Equal(["check"], fixture.S3.Calls);
    }

    [Fact]
    public void S3DefaultsToFiveConnections()
    {
        Assert.Equal(5, BackupEngine.ResolvedConnections(EngineFixture.S3Config, null, 16));
        Assert.Equal(16, BackupEngine.ResolvedConnections(EngineFixture.Config, null, 16));
    }
}
