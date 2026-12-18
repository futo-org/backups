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
    [InlineData("http://s3.example.com", "http://s3.example.com")]
    [InlineData("HTTP://192.168.1.10:9000/", "http://192.168.1.10:9000")]
    [InlineData("nas.local:9000", "https://nas.local:9000")]
    public void TheEndpointIsNormalised(string entered, string expected) =>
        Assert.Equal(expected, S3Storage.Create(entered, "", "bucket", "", "key").Endpoint);

    [Theory]
    [InlineData("", S3SettingsProblem.EndpointInvalid)]
    [InlineData("https://s3.example.com/path", S3SettingsProblem.EndpointInvalid)]
    [InlineData("https://s3.example.com?x=1", S3SettingsProblem.EndpointInvalid)]
    [InlineData("ftp://s3.example.com", S3SettingsProblem.EndpointInvalid)]
    [InlineData("http://s3.example.com#top", S3SettingsProblem.EndpointInvalid)]
    [InlineData("http://user:pass@s3.example.com", S3SettingsProblem.EndpointInvalid)]
    public void AnUnusableEndpointIsRefused(string endpoint, S3SettingsProblem problem) =>
        Assert.Equal(problem, Assert.Throws<S3SettingsException>(() => S3Storage.Create(endpoint, "", "bucket", "", "key")).Problem);

    [Theory]
    [InlineData("http://s3.example.com", true)]
    [InlineData(" HTTP://nas.local:9000", true)]
    [InlineData("https://s3.example.com", false)]
    [InlineData("s3.example.com", false)]
    [InlineData("", false)]
    public void AnEndpointTypedWithHttpIsPlainHttp(string endpoint, bool expected) => Assert.Equal(expected, S3Storage.IsPlainHttp(endpoint));

    [Theory]
    [InlineData("https://nas.local:9000", true, true)]
    [InlineData("nas.local:9000", true, true)]
    [InlineData("https://nas.local:9000", false, false)]
    [InlineData("http://nas.local:9000", true, false)]
    public void CertificateVerificationCanBeSkippedOnlyOverHttps(string endpoint, bool asked, bool expected) =>
        Assert.Equal(expected, S3Storage.Create(endpoint, "", "bucket", "", "key", asked).InsecureTls);

    [Fact]
    public void TheFormDraftKeepsTheCertificateChoice()
    {
        var storage = Storage with { InsecureTls = true };

        var draft = S3StorageDraft.From(storage) with { SecretAccessKey = "secret" };

        Assert.True(draft.InsecureTls);
        Assert.Equal(storage, draft.Storage());
        Assert.False(S3StorageDraft.From(Storage).Storage().InsecureTls);
    }

    [Fact]
    public void AStorageSavedBeforeTheCertificateChoiceLoadsVerifyingAndSavesUnchanged()
    {
        const string Saved = """{"endpoint":"https://s3.example.com","region":"","bucket":"bucket","prefix":"backups","accessKeyId":"key"}""";

        var storage = JsonSerializer.Deserialize<S3Storage>(Saved, ConfigStore.JsonOptions)!;
        using var resaved = JsonDocument.Parse(JsonSerializer.Serialize(storage, ConfigStore.JsonOptions));

        Assert.False(storage.InsecureTls);
        Assert.Equal(EngineFixture.S3Storage with { Region = "", AccessKeyId = "key" }, storage);
        Assert.Equal(["accessKeyId", "bucket", "endpoint", "prefix", "region"], resaved.RootElement.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void SkippingCertificateVerificationIsSavedAndLoadsBack()
    {
        var json = JsonSerializer.Serialize(Storage with { InsecureTls = true }, ConfigStore.JsonOptions);

        using var saved = JsonDocument.Parse(json);
        Assert.True(saved.RootElement.GetProperty("insecureTls").GetBoolean());
        Assert.True(JsonSerializer.Deserialize<S3Storage>(json, ConfigStore.JsonOptions)!.InsecureTls);
    }

    [Fact]
    public void BucketAndAccessKeyAreRequiredAndTheFolderLosesItsSlashes()
    {
        Assert.Equal(S3SettingsProblem.BucketMissing, Assert.Throws<S3SettingsException>(() => S3Storage.Create("s3.example.com", "", " ", "", "key")).Problem);
        Assert.Equal(S3SettingsProblem.AccessKeyMissing, Assert.Throws<S3SettingsException>(() => S3Storage.Create("s3.example.com", "", "bucket", "", " ")).Problem);
        Assert.Equal("a/b", S3Storage.Create("s3.example.com", "", "bucket", " /a/b/ ", "key").Prefix);
    }

    [Theory]
    [InlineData("a//b", "a/b")]
    [InlineData("/a///b/", "a/b")]
    [InlineData("photos.2026", "photos.2026")]
    [InlineData("a/.hidden/b..c", "a/.hidden/b..c")]
    public void TheFolderIsCanonical(string entered, string expected)
    {
        var storage = S3Storage.Create("s3.example.com", "", "bucket", entered, "key");

        Assert.Equal(expected, storage.Prefix);
        Assert.Equal($"{expected}/", storage.ListPrefix);
        Assert.Equal($"{expected}/repo-1/", storage.RepositoryPrefix("repo-1"));
        Assert.Equal($"s3:https://s3.example.com/bucket/{expected}", storage.DestinationKey);
        Assert.Equal($"s3:https://s3.example.com/bucket/{expected}/repo-1", storage.ResticRepository("repo-1"));
    }

    [Theory]
    [InlineData("a/./b")]
    [InlineData("a/../b")]
    [InlineData(".")]
    [InlineData("a/..")]
    public void AFolderWithDotSegmentsIsRefused(string entered)
    {
        var error = Assert.Throws<S3SettingsException>(() => S3Storage.Create("s3.example.com", "", "bucket", entered, "key"));

        Assert.Equal(S3SettingsProblem.FolderDotSegment, error.Problem);
        Assert.Equal("The folder cannot contain . or .. as a part of its path.", error.Message);
    }

    [Theory]
    [InlineData("a\rb")]
    [InlineData("a\nb")]
    [InlineData("a\tb")]
    [InlineData("a\0b")]
    public void AFolderWithControlCharactersIsRefused(string entered)
    {
        var error = Assert.Throws<S3SettingsException>(() => S3Storage.Create("s3.example.com", "", "bucket", entered, "key"));

        Assert.Equal(S3SettingsProblem.FolderControlCharacter, error.Problem);
        Assert.Equal("The folder cannot contain control characters.", error.Message);
    }

    [Theory]
    [InlineData("photos.2026")]
    [InlineData("a b")]
    public void AFolderWithOrdinaryCharactersIsAccepted(string entered) =>
        Assert.Equal(entered, S3Storage.Create("s3.example.com", "", "bucket", entered, "key").Prefix);

    [Fact]
    public void AHandEditedFolderWithAControlCharacterStillLoads()
    {
        const string json = """{"endpoint":"https://s3.example.com","region":"","bucket":"bucket","prefix":"a\nb","accessKeyId":"key"}""";

        Assert.Equal("a\nb", JsonSerializer.Deserialize<S3Storage>(json, ConfigStore.JsonOptions)!.Prefix);
    }

    [Theory]
    [InlineData("a//b", "a/b")]
    [InlineData("a/./b", "a/b")]
    [InlineData("a/../b", "b")]
    [InlineData("backups", "backups")]
    public void AFolderSavedByAnOlderBuildLoadsAndAddressesWhereResticWrote(string saved, string expected)
    {
        var json = $$"""{"endpoint":"https://s3.example.com","region":"","bucket":"bucket","prefix":"{{saved}}","accessKeyId":"key"}""";

        var storage = JsonSerializer.Deserialize<S3Storage>(json, ConfigStore.JsonOptions)!;
        using var resaved = JsonDocument.Parse(JsonSerializer.Serialize(storage, ConfigStore.JsonOptions));

        Assert.Equal(expected, storage.Prefix);
        Assert.Equal($"{expected}/repo-1/", storage.RepositoryPrefix("repo-1"));
        Assert.Equal($"s3:https://s3.example.com/bucket/{expected}/repo-1", storage.ResticRepository("repo-1"));
        Assert.Equal($"s3:https://s3.example.com/bucket/{expected}", storage.DestinationKey);
        Assert.Equal(expected, resaved.RootElement.GetProperty("prefix").GetString());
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

    [Theory]
    [InlineData("a#b", "s3:https://s3.example.com/bucket/a%23b/repo-1")]
    [InlineData("a?b/c", "s3:https://s3.example.com/bucket/a%3Fb/c/repo-1")]
    [InlineData("a%2Fb", "s3:https://s3.example.com/bucket/a%252Fb/repo-1")]
    public void ResticDecodesTheRepositoryPathBackToTheFolderTheAppWritesTo(string prefix, string expected)
    {
        var storage = Storage with { Prefix = prefix };

        Assert.Equal(expected, storage.ResticRepository("repo-1"));
        Assert.Equal($"{prefix}/repo-1/", storage.RepositoryPrefix("repo-1"));
        Assert.Equal($"s3:https://s3.example.com/bucket/{prefix}", storage.DestinationKey);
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
        Assert.DoesNotContain("--insecure-tls", invocation.Arguments);
    }

    [Fact]
    public void AnS3ContextThatSkipsCertificateVerificationPassesInsecureTlsToEveryCommand()
    {
        var context = new ResticContext(Storage.ResticRepository("repo-1"), "password", "cache", 5) { S3 = new ResticS3Access("AKIDEXAMPLE", "secret", "eu-central-1", InsecureTls: true) };

        var invocations = new[]
        {
            ResticCommand.Initialize(context), ResticCommand.Unlock(context), ResticCommand.Snapshots(context), ResticCommand.Stats(context),
            ResticCommand.Backup(context, [@"C:\Data"], [], "pc", DesktopPlatform.Windows), ResticCommand.Restore(context, "abc", @"C:\Restore"), ResticCommand.Ls(context, "abc", "/"),
            ResticCommand.CatConfig(context), ResticCommand.KeyList(context), ResticCommand.KeyAdd(context, "new"), ResticCommand.KeyRemove(context, "id"),
        };

        Assert.All(invocations, invocation => Assert.Single(invocation.Arguments, argument => argument == "--insecure-tls"));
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
    public void AddingS3LeavesTheFutoBackupOnAndRemovingItRemembersTheS3Backup()
    {
        var futo = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { RepositoryId = "futo-repo" };

        var both = futo.UsingS3Storage(Storage).WithRepository(BackupDestination.S3, "s3-repo");
        Assert.Equal([BackupDestination.Futo, BackupDestination.S3], both.Destinations(true));
        Assert.Equal([BackupDestination.S3], both.Destinations(false));
        Assert.Equal("futo-repo", both.RepositoryId);

        var removed = both.RemovingS3Storage();
        Assert.Null(removed.S3);
        Assert.Equal([BackupDestination.Futo], removed.Destinations(true));
        Assert.Equal("s3-repo", removed.UsingS3Storage(Storage).S3Repository?.RepositoryId);
    }

    [Fact]
    public void StoppingFutoRemembersItsBackupForLater()
    {
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { RepositoryId = "futo-repo", LastRun = new RunRecord { Status = BackupStatus.Complete } };

        var stopped = config.StoppingFuto();
        Assert.Null(stopped.RepositoryId);
        Assert.Empty(stopped.Destinations(true));

        var resumed = stopped.ResumingFuto();
        Assert.Equal("futo-repo", resumed.RepositoryId);
        Assert.Equal(BackupStatus.Complete, resumed.LastRun?.Status);
        Assert.Null(resumed.RepositoriesByServer);
    }

    [Fact]
    public void AnS3ViewCarriesTheS3RepositoryAndItsHistory()
    {
        var run = new RunRecord { Status = BackupStatus.Warn };
        var config = (AppConfig.Defaults("pc", Home, DesktopPlatform.Windows) with { RepositoryId = "futo-repo", WriteOnce = true, LastRun = new RunRecord() })
            .UsingS3Storage(Storage)
            .WithRepository(BackupDestination.S3, "s3-repo")
            .WithLastRun(BackupDestination.S3, run);

        var view = config.For(BackupDestination.S3);

        Assert.True(view.UsesS3);
        Assert.Equal("s3-repo", view.RepositoryId);
        Assert.Equal(run, view.LastRun);
        Assert.False(view.IsWriteOnce);
        Assert.Same(view, view.For(BackupDestination.S3));
        Assert.Throws<InvalidOperationException>(() => view.For(BackupDestination.Futo));
        Assert.False(config.UsesS3);
        Assert.Equal("futo-repo", config.For(BackupDestination.Futo).RepositoryId);
    }

    [Fact]
    public void NewKeysForTheSameFolderKeepTheRepository()
    {
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows).UsingS3Storage(Storage).WithRepository(BackupDestination.S3, "s3-repo");

        var rekeyed = config.UsingS3Storage(Storage with { AccessKeyId = "NEWKEY", Region = "us-west-2" });

        Assert.Equal("s3-repo", rekeyed.S3Repository?.RepositoryId);
        Assert.Equal("NEWKEY", rekeyed.S3?.AccessKeyId);
    }

    [Fact]
    public void AnotherFolderInTheSameBucketIsAnotherDestination()
    {
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows).UsingS3Storage(Storage).WithRepository(BackupDestination.S3, "s3-repo");

        Assert.Null(config.UsingS3Storage(Storage with { Prefix = "other" }).S3Repository?.RepositoryId);
    }

    [Fact]
    public void ChangingTheServerKeepsTheS3Repository()
    {
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows).UsingS3Storage(Storage).WithRepository(BackupDestination.S3, "s3-repo") with { RepositoryId = "futo-repo" };

        var switched = config.SwitchingServer(AppConfig.DevServerUrl);

        Assert.Equal(AppConfig.DevServerUrl, switched.ServerUrl);
        Assert.Null(switched.RepositoryId);
        Assert.Equal("s3-repo", switched.S3Repository?.RepositoryId);
    }

    [Fact]
    public void S3StorageIsNamedByItsHostAndIsNeverWriteOnce()
    {
        var config = (AppConfig.Defaults("pc", Home, DesktopPlatform.Windows).UsingS3Storage(Storage with { Endpoint = "http://localhost:9000" }) with { WriteOnce = true }).For(BackupDestination.S3);

        Assert.Equal("localhost:9000", config.DestinationDisplayName);
        Assert.Equal("localhost:9000", config.ServerName());
        Assert.False(config.IsWriteOnce);
    }

    [Fact]
    public void BothDestinationsSurviveTheConfigFile()
    {
        var config = AppConfig.Defaults("pc", Home, DesktopPlatform.Windows).UsingS3Storage(Storage).WithRepository(BackupDestination.S3, "s3-repo") with { RepositoryId = "futo-repo" };

        var json = JsonSerializer.Serialize(config, ConfigStore.JsonOptions);
        var read = JsonSerializer.Deserialize<AppConfig>(json, ConfigStore.JsonOptions)!;

        Assert.Contains("\"accessKeyId\": \"AKIDEXAMPLE\"", json, StringComparison.Ordinal);
        Assert.Contains("\"s3Repository\": {", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\"target\"", json, StringComparison.OrdinalIgnoreCase);
        Assert.Equal(Storage, read.S3);
        Assert.Equal("s3-repo", read.S3Repository?.RepositoryId);
        Assert.Equal("futo-repo", read.RepositoryId);
        Assert.False(read.UsesS3);
    }
}
