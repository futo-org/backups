using System.Globalization;

using FutoBackups.Core.State;

namespace FutoBackups.Linux.Cli.Syntax;

internal static class BackupOptions
{
    public const string DefaultName = "system";
    public const string DefaultFolder = "/";
    public const string DefaultRetention = "60d";

    private static readonly string[] Days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

    public static bool ValidName(string name) => name.Length is > 0 and <= 32 && name[0] != '-' &&
        name.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c == '-');

    public static bool ValidDevice(string device) =>
        device.Length is > 0 and <= 255 && device == device.Trim() && !device.Any(char.IsControl);

    public static bool ValidServer(Uri uri) => uri.IsAbsoluteUri && uri.UserInfo.Length == 0 &&
        uri.Fragment.Length == 0 && uri.Query.Length == 0 &&
        (uri.Scheme == Uri.UriSchemeHttps || (uri.Scheme == Uri.UriSchemeHttp && uri.IsLoopback));

    public static string Daily(Schedule schedule) => FormattableString.Invariant($"daily@{schedule.Hour:00}:{schedule.Minute:00}");

    public static Schedule? ParseSchedule(string value, TimeProvider time)
    {
        if (value == "manual") return Schedule.Manual;
        if (value == "hourly") return Schedule.Hourly;
        if (value.StartsWith("cron@", StringComparison.Ordinal))
        {
            var cron = value[5..];
            return Schedule.Check(cron, time.GetUtcNow(), time.LocalTimeZone) == CronCheck.Valid ? Schedule.Custom(cron) : null;
        }

        var parts = value.Split('@');
        if (!TimeOnly.TryParseExact(parts[^1], "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var at) ||
            at.ToString("HH:mm", CultureInfo.InvariantCulture) != parts[^1]) return null;
        if (parts is ["daily", _]) return Schedule.Daily(at.Hour, at.Minute);
        if (parts is ["weekly", var day, _] && Array.IndexOf(Days, day) is >= 0 and var index)
        {
            return Schedule.Weekly((DayOfWeek)index, at.Hour, at.Minute);
        }

        return null;
    }

    public static RetentionPreset? ParseRetention(string value) => value switch
    {
        "15d" => RetentionPreset.Days15,
        "30d" => RetentionPreset.Days30,
        DefaultRetention => RetentionPreset.Days60,
        "90d" => RetentionPreset.Days90,
        "latest-two" => RetentionPreset.LatestTwo,
        "never" => RetentionPreset.Never,
        _ => null,
    };
}
