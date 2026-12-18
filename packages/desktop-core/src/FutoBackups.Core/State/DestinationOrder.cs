using System.Text.Json.Serialization;

using FutoBackups.Core.Strings;

namespace FutoBackups.Core.State;

[JsonConverter(typeof(JsonStringEnumConverter<DestinationOrder>))]
public enum DestinationOrder
{
    [JsonStringEnumMemberName("futoFirst")]
    FutoFirst,

    [JsonStringEnumMemberName("s3First")]
    S3First,

    [JsonStringEnumMemberName("together")]
    Together,
}

public static class DestinationOrders
{
    public static IReadOnlyList<DestinationOrder> All { get; } = Enum.GetValues<DestinationOrder>();

    public static bool IsSequential(this DestinationOrder order) => order != DestinationOrder.Together;

    public static IReadOnlyList<BackupDestination> Arrange(this DestinationOrder order, IReadOnlyList<BackupDestination> destinations) => order == DestinationOrder.S3First
        ? [.. destinations.OrderByDescending(destination => destination == BackupDestination.S3)]
        : [.. destinations.OrderBy(destination => destination == BackupDestination.S3)];

    public static string Label(this DestinationOrder order) => order switch
    {
        DestinationOrder.S3First => Text.SettingsBackupOrderS3First,
        DestinationOrder.Together => Text.SettingsBackupOrderTogether,
        _ => Text.SettingsBackupOrderFutoFirst,
    };
}
