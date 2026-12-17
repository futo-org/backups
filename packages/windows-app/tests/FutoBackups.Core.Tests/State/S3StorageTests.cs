using System.Text.Json;

using FutoBackups.Core.Restic;
using FutoBackups.Core.State;

namespace FutoBackups.Core.Tests.State;

public class S3StorageTests
{
    private const string Home = @"C:\Users\test";
    private static readonly S3Storage Storage = EngineFixture.S3Storage;

    [Theory]
    [InlineData(" s3.example.com/ ", "https://s3.example.com")]
    [InlineData("HTTPS://S3.Example.com:9000//", "https://s3.example.com:9000")]
    [InlineData("https://s3.eu-central-003.backblazeb2.com", "https://s3.eu-central-003.backblazeb2.com")]
    [InlineData("http://localhost:9000", "http://localhost:9000")]
    [InlineData("http://127.0.0.1:9000/", "http://127.0.0.1:9000")]
    public void TheEndpointIsNormalised(string entered, string expected) =>
        Assert.Equal(expected, S3Storage.Create(entered, "", "bucket", "", "key").Endpoint);

    [Theory]
    [InlineData("", S3SettingsProblem.EndpointInvalid)]
    [InlineData("https://s3.example.com/path", S3SettingsProblem.EndpointInvalid)]
    [InlineData("https://s3.example.com?x=1", S3SettingsProblem.EndpointInvalid)]
    [InlineData("ftp://s3.example.com", S3SettingsProblem.EndpointInvalid)]
    [InlineData("http://s3.example.com", S3SettingsProblem.EndpointInsecure)]
    public void AnUnusableEndpointIsRefused(string endpoint, S3SettingsProblem problem) =>
        Assert.Equal(problem, Assert.Throws<S3SettingsException>(() => S3Storage.Create(endpoint, "", "bucket", "", "key")).Problem);

    [Fact]
    public void BucketAndAccessKeyAreRequiredAndTheFolderLosesItsSlashes()
    {
        Assert.Equal(S3SettingsProblem.BucketMissing, Assert.Throws<S3SettingsException>(() => S3Storage.Create("s3.example.com", "", " ", "", "key")).Problem);
        Assert.Equal(S3SettingsProblem.AccessKeyMissing, Assert.Throws<S3SettingsException>(() => S3Storage.Create("s3.example.com", "", "bucket", "", " ")).Problem);
        Assert.Equal("a/b", S3Storage.Create("s3.example.com", "", "bucket", " /a/b/ ", "key").Prefix);
    }

    [Fact]
    public void AnEmptySecretKeepsTheSavedOne()
    {
        Assert.Equal("new", S3Storage.Secret(" new ", "saved"));
        Assert.Equal("saved", S3Storage.Secret(" ", "saved"));
        Assert.Equal(S3SettingsProblem.SecretMissing, Assert.Throws<S3SettingsException>(() => S3Storage.Secret("", null)).Problem);
    }

    [Fact]
    public void AnEmptyRegionSignsForUsEast1() => Assert.Equal("us-east-1", (Storage with { Region = "" }).SigningRegion);

    [Fact]
    public void EachRepositoryLivesInItsOwnFolder()
    {
        Assert.Equal("s3:https://s3.example.com/bucket/backups/repo-1", Storage.ResticRepository("repo-1"));
        Assert.Equal("backups/repo-1/futo-backups.json", Storage.MetadataKey("repo-1"));
        Assert.Equal("backups/", Storage.ListPrefix);
        var root = Storage with { Prefix = "" };
        Assert.Equal("s3:https://s3.example.com/bucket/repo-1", root.ResticRepository("repo-1"));
        Assert.Equal("repo-1/futo-backups.json", root.MetadataKey("repo-1"));
        Assert.Equal(string.Empty, root.ListPrefix);
    }

    [Fact]
    public void AnS3ContextPassesKeysInTheEnvironmentAndUsesS3Options()
    {
        var context = new ResticContext(Storage.ResticRepository("repo-1"), "password", "cache", 5) { S3 = new ResticS3Access("AKIDEXAMPLE", "secret", "eu-central-1"), UploadLimitKiB = 512 };

        var invocation = ResticCommand.Snapshots(context);

        Assert.Equal("s3:https://s3.example.com/bucket/backups/repo-1", invocation.Environment["RESTIC_REPOSITORY"]);
        Assert.Equal("AKIDEXAMPLE", invocation.Environment["AWS_ACCESS_KEY_ID"]);
        Assert.Equal("secret", invocation.Environment["AWS_SECRET_ACCESS_KEY"]);
        Assert.Equal("eu-central-1", invocation.Environment["AWS_DEFAULT_REGION"]);
        Assert.Contains("s3.connections=5", invocation.Arguments);
        Assert.DoesNotContain(invocation.Arguments, argument => argument.StartsWith("rest.", StringComparison.Ordinal) || argument.Contains("secret", StringComparison.Ordinal));
        Assert.Equal("512", invocation.Arguments[invocation.Arguments.ToList().IndexOf("--limit-upload") + 1]);
    }

    [Fact]
    public void AFutoContextKeepsTheRestOptionsAndNoKeys()
    {
        var invocation = ResticCommand.Snapshots(new ResticContext("rest:http://127.0.0.1:1/", "password", "cache", 8));

        Assert.Contains("rest.connections=8", invocation.Arguments);
        Assert.DoesNotContain("--limit-upload", invocation.Arguments);
        Assert.DoesNotContain(invocation.Environment.Keys, name => name.StartsWith("AWS_", StringComparison.Ordinal));
    }

    [Fact]
    public void SwitchingBetweenFutoAndS3RemembersEachRepository()
    {
        var futo = AppConfig.Defaults("pc", Home) with { RepositoryId = "futo-repo" };

        var s3 = futo.UsingS3Storage(Storage);
        Assert.True(s3.UsesS3);
        Assert.Null(s3.RepositoryId);
        var backOnFuto = (s3 with { RepositoryId = "s3-repo" }).UsingFutoStorage();
        Assert.False(backOnFuto.UsesS3);
        Assert.Equal("futo-repo", backOnFuto.RepositoryId);
        Assert.Equal(Storage, backOnFuto.S3);
        Assert.Equal("s3-repo", backOnFuto.UsingS3Storage(Storage).RepositoryId);
    }

    [Fact]
    public void NewKeysForTheSameFolderKeepTheRepository()
    {
        var config = AppConfig.Defaults("pc", Home).UsingS3Storage(Storage) with { RepositoryId = "s3-repo" };

        var rekeyed = config.UsingS3Storage(Storage with { AccessKeyId = "NEWKEY", Region = "us-west-2" });

        Assert.Equal("s3-repo", rekeyed.RepositoryId);
        Assert.Equal("NEWKEY", rekeyed.S3?.AccessKeyId);
    }

    [Fact]
    public void AnotherFolderInTheSameBucketIsAnotherDestination()
    {
        var config = AppConfig.Defaults("pc", Home).UsingS3Storage(Storage) with { RepositoryId = "s3-repo" };

        Assert.Null(config.UsingS3Storage(Storage with { Prefix = "other" }).RepositoryId);
    }

    [Fact]
    public void ChangingTheServerWhileOnS3KeepsTheRepository()
    {
        var config = AppConfig.Defaults("pc", Home).UsingS3Storage(Storage) with { RepositoryId = "s3-repo" };

        var switched = config.SwitchingServer(AppConfig.DevServerUrl);

        Assert.Equal(AppConfig.DevServerUrl, switched.ServerUrl);
        Assert.Equal("s3-repo", switched.RepositoryId);
    }

    [Fact]
    public void S3StorageIsNamedByItsHostAndIsNeverWriteOnce()
    {
        var config = AppConfig.Defaults("pc", Home).UsingS3Storage(Storage with { Endpoint = "http://localhost:9000" }) with { WriteOnce = true };

        Assert.Equal("localhost:9000", config.DestinationDisplayName);
        Assert.Equal("localhost:9000", config.ServerName());
        Assert.False(config.IsWriteOnce);
    }

    [Fact]
    public void TheStorageChoiceSurvivesTheConfigFile()
    {
        var config = AppConfig.Defaults("pc", Home).UsingS3Storage(Storage);

        var json = JsonSerializer.Serialize(config, ConfigStore.JsonOptions);
        var read = JsonSerializer.Deserialize<AppConfig>(json, ConfigStore.JsonOptions)!;

        Assert.Contains("\"storage\": \"s3\"", json, StringComparison.Ordinal);
        Assert.Contains("\"accessKeyId\": \"AKIDEXAMPLE\"", json, StringComparison.Ordinal);
        Assert.Equal(Storage, read.S3);
        Assert.True(read.UsesS3);
    }
}
