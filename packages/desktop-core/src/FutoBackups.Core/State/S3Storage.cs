using System.Text.Json.Serialization;

using FutoBackups.Core.Strings;

namespace FutoBackups.Core.State;

[JsonConverter(typeof(JsonStringEnumConverter<BackupDestination>))]
public enum BackupDestination
{
    [JsonStringEnumMemberName("futo")]
    Futo,

    [JsonStringEnumMemberName("s3")]
    S3,
}

public static class BackupDestinations
{
    public static string Title(this BackupDestination destination) => destination == BackupDestination.S3 ? Text.StorageS3 : Text.CommonAppName;

    public static string InSentence(this BackupDestination destination) => destination == BackupDestination.S3 ? Text.StorageS3InSentence : Text.CommonAppName;
}

public sealed record DestinationState(
    [property: JsonPropertyName("repositoryId")] string? RepositoryId = null,
    [property: JsonPropertyName("lastRun")] RunRecord? LastRun = null,
    [property: JsonPropertyName("failureNotifiedAt")] DateTimeOffset? FailureNotifiedAt = null,
    [property: JsonPropertyName("earlierKey")] string? EarlierKey = null);

public enum S3SettingsProblem
{
    EndpointInvalid,
    BucketMissing,
    AccessKeyMissing,
    SecretMissing,
    FolderDotSegment,
    FolderControlCharacter,
}

public sealed class S3SettingsException(S3SettingsProblem problem) : Exception(problem switch
{
    S3SettingsProblem.EndpointInvalid => Text.S3EndpointInvalid,
    S3SettingsProblem.BucketMissing => Text.S3BucketRequired,
    S3SettingsProblem.AccessKeyMissing => Text.S3AccessKeyRequired,
    S3SettingsProblem.FolderDotSegment => Text.S3FolderDotSegment,
    S3SettingsProblem.FolderControlCharacter => Text.S3FolderControlCharacter,
    _ => Text.S3SecretRequired,
})
{
    public S3SettingsProblem Problem { get; } = problem;
}

public sealed record S3Storage(
    [property: JsonPropertyName("endpoint")] string Endpoint,
    [property: JsonPropertyName("region")] string Region,
    [property: JsonPropertyName("bucket")] string Bucket,
    string Prefix,
    [property: JsonPropertyName("accessKeyId")] string AccessKeyId,
    [property: JsonPropertyName("insecureTls"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool InsecureTls = false)
{
    [JsonPropertyName("prefix")]
    public string Prefix { get; init => field = CleanedPrefix(value); } = CleanedPrefix(Prefix);

    public const string DefaultRegion = "us-east-1";

    public const string MetadataFile = "futo-backups.json";

    public const string DestinationKeyPrefix = "s3:";

    [JsonIgnore] public string SigningRegion => Region.Length == 0 ? DefaultRegion : Region;

    [JsonIgnore] public Uri EndpointUri => new(Endpoint);

    [JsonIgnore] public string ListPrefix => Prefix.Length == 0 ? string.Empty : Prefix + "/";

    [JsonIgnore] public string DestinationKey => DestinationKeyPrefix + Location;

    [JsonIgnore] public string Location => Prefix.Length == 0 ? $"{Endpoint}/{Bucket}" : $"{Endpoint}/{Bucket}/{Prefix}";

    [JsonIgnore] public string BucketLocation => Prefix.Length == 0 ? Bucket : $"{Bucket}/{Prefix}";

    [JsonIgnore] public string DisplayName => DisplayNameOf(Location);

    public static string DisplayNameOf(string location)
    {
        var scheme = location.IndexOf("://", StringComparison.Ordinal);
        return scheme < 0 ? location : location[(scheme + 3)..];
    }

    [JsonIgnore]
    public string HostDisplayName
    {
        get
        {
            var endpoint = EndpointUri;
            return endpoint.IsDefaultPort ? endpoint.Host : $"{endpoint.Host}:{endpoint.Port}";
        }
    }

    public string RepositoryPrefix(string repositoryId) => $"{ListPrefix}{repositoryId}/";

    public string MetadataKey(string repositoryId) => RepositoryPrefix(repositoryId) + MetadataFile;

    public string ResticRepository(string repositoryId)
    {
        var segments = Prefix.Split('/', StringSplitOptions.RemoveEmptyEntries).Prepend(Bucket).Append(repositoryId);
        return $"s3:{Endpoint}/{string.Join('/', segments.Select(Uri.EscapeDataString))}";
    }

    public static bool IsPlainHttp(string endpoint) => endpoint.TrimStart().StartsWith("http://", StringComparison.OrdinalIgnoreCase);

    public static S3Storage Create(string endpoint, string region, string bucket, string prefix, string accessKeyId, bool insecureTls = false)
    {
        var normalisedEndpoint = NormalisedEndpoint(endpoint);
        var trimmedBucket = bucket.Trim();
        if (trimmedBucket.Length == 0) throw new S3SettingsException(S3SettingsProblem.BucketMissing);
        var trimmedKey = accessKeyId.Trim();
        if (trimmedKey.Length == 0) throw new S3SettingsException(S3SettingsProblem.AccessKeyMissing);
        var trimmedPrefix = prefix.Trim().Trim('/').Trim();
        if (trimmedPrefix.Any(char.IsControl)) throw new S3SettingsException(S3SettingsProblem.FolderControlCharacter);
        var segments = trimmedPrefix.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (segments.Any(segment => segment is "." or "..")) throw new S3SettingsException(S3SettingsProblem.FolderDotSegment);
        var skipsCertificateCheck = insecureTls && normalisedEndpoint.StartsWith("https://", StringComparison.Ordinal);
        return new S3Storage(normalisedEndpoint, region.Trim(), trimmedBucket, string.Join('/', segments), trimmedKey, skipsCertificateCheck);
    }

    private static string CleanedPrefix(string prefix)
    {
        var segments = new List<string>();
        foreach (var segment in prefix.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (segment == ".") continue;
            if (segment == ".." && segments.Count > 0 && segments[^1] != "..") segments.RemoveAt(segments.Count - 1);
            else segments.Add(segment);
        }

        return string.Join('/', segments);
    }

    public static string Secret(string? entered, string? stored)
    {
        var trimmed = entered?.Trim() ?? string.Empty;
        if (trimmed.Length > 0) return trimmed;
        return stored is { Length: > 0 } ? stored : throw new S3SettingsException(S3SettingsProblem.SecretMissing);
    }

    internal static string NormalisedEndpoint(string input)
    {
        var text = input.Trim().TrimEnd('/');
        if (text.Length > 0 && !text.Contains("://", StringComparison.Ordinal))
        {
            text = "https://" + text;
        }

        if (!Uri.TryCreate(text, UriKind.Absolute, out var url)
            || url.Scheme is not ("http" or "https")
            || url.Host.Length == 0
            || url.AbsolutePath != "/"
            || url.Query.Length > 0
            || url.Fragment.Length > 0
            || url.UserInfo.Length > 0)
        {
            throw new S3SettingsException(S3SettingsProblem.EndpointInvalid);
        }

        var host = url.Host.ToLowerInvariant();
        return url.IsDefaultPort ? $"{url.Scheme}://{host}" : $"{url.Scheme}://{host}:{url.Port}";
    }
}

public sealed record S3StorageDraft(
    string Endpoint = "",
    string Region = "",
    string Bucket = "",
    string Prefix = "",
    string AccessKeyId = "",
    string SecretAccessKey = "",
    bool InsecureTls = false)
{
    public static S3StorageDraft From(S3Storage? storage) => storage is null
        ? new S3StorageDraft()
        : new S3StorageDraft(storage.Endpoint, storage.Region, storage.Bucket, storage.Prefix, storage.AccessKeyId, InsecureTls: storage.InsecureTls);

    public S3Storage Storage() => S3Storage.Create(Endpoint, Region, Bucket, Prefix, AccessKeyId, InsecureTls);

    public string Secret(string? stored) => S3Storage.Secret(SecretAccessKey, stored);
}
