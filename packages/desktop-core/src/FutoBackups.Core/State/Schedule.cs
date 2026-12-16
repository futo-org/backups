using System.Globalization;
using System.Text.Json.Serialization;

using Cronos;

using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.State;

public enum ScheduleKind
{
    Manual,
    Hourly,
    Daily,
    Weekly,
    Custom,
}

public enum CronCheck
{
    Valid,
    Invalid,
    NeverRuns,
    TooFrequent,
}

public sealed record Schedule(
    [property: JsonPropertyName("kind")] ScheduleKind Kind,
    [property: JsonPropertyName("weekday")] DayOfWeek Weekday = DayOfWeek.Sunday,
    [property: JsonPropertyName("hour")] int Hour = 12,
    [property: JsonPropertyName("minute")] int Minute = 0,
    [property: JsonPropertyName("cron")] string? Cron = null)
{
    public static readonly Schedule Manual = new(ScheduleKind.Manual);

    public static readonly Schedule Hourly = new(ScheduleKind.Hourly);

    public static Schedule Daily(int hour, int minute) => new(ScheduleKind.Daily, DayOfWeek.Sunday, hour, minute);

    public static Schedule Weekly(DayOfWeek weekday, int hour, int minute) => new(ScheduleKind.Weekly, weekday, hour, minute);

    public const string ExampleCron = "0 3 * * *";

    public static Schedule Custom(string cron) => new(ScheduleKind.Custom, Cron: cron);

    public static CronCheck Check(string cron, DateTimeOffset now, TimeZoneInfo zone)
    {
        if (Parse(cron) is not { } expression) return CronCheck.Invalid;
        if (expression.GetNextOccurrence(now, zone) is not { } first) return CronCheck.NeverRuns;
        var runs = expression.GetOccurrences(first, first.AddYears(5), zone).Take(100).ToList();
        return runs.Zip(runs.Skip(1)).Any(pair => pair.Second - pair.First < TimeSpan.FromHours(1)) ? CronCheck.TooFrequent : CronCheck.Valid;
    }

    public static Schedule SpreadDefault(Random random)
    {
        var slot = random.Next(36);
        return Daily(11 + slot / 12, slot % 12 * 5);
    }

    [JsonIgnore]
    public string Summary => Kind switch
    {
        ScheduleKind.Manual => Text.ScheduleOnlyWhenYouStart,
        ScheduleKind.Hourly => Text.ScheduleEveryHour,
        ScheduleKind.Daily => string.Format(CultureInfo.CurrentCulture, Text.ScheduleEveryDayAt, TimeText),
        ScheduleKind.Custom => string.Format(CultureInfo.CurrentCulture, Text.ScheduleCustomSummary, Cron),
        _ => string.Format(CultureInfo.CurrentCulture, Text.ScheduleEveryWeekdayAt, Format.Culture.DateTimeFormat.GetDayName(Weekday), TimeText),
    };

    [JsonIgnore]
    public string? CronEquivalent => Kind switch
    {
        ScheduleKind.Manual => null,
        ScheduleKind.Hourly => "0 * * * *",
        ScheduleKind.Daily => string.Create(CultureInfo.InvariantCulture, $"{Minute} {Hour} * * *"),
        ScheduleKind.Weekly => string.Create(CultureInfo.InvariantCulture, $"{Minute} {Hour} * * {(int)Weekday}"),
        _ => Cron is { } cron ? PortableCron(cron) : null,
    };

    private static string? PortableCron(string cron)
    {
        var fields = cron.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(field => field == "?" ? "*" : field).ToArray();
        if (fields.Length != 5) return null;
        var (dayOfMonth, dayOfWeek) = (fields[2].ToUpperInvariant(), fields[4].ToUpperInvariant());
        if (dayOfMonth.IndexOfAny(['L', 'W']) >= 0 || dayOfWeek.IndexOfAny(['L', '#']) >= 0) return null;
        if (HasReversedRange(fields[3], MonthNames, 1) || HasReversedRange(dayOfWeek, DayNames, 0) || fields.Take(3).Any(field => HasReversedRange(field, [], 0))) return null;
        return dayOfMonth != "*" && dayOfWeek != "*" ? null : string.Join(' ', fields);
    }

    private static readonly string[] MonthNames = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

    private static readonly string[] DayNames = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

    private static bool HasReversedRange(string field, string[] names, int firstValue) =>
        field.Split(',').Select(part => part.Split('/')[0].Split('-')).Any(bounds =>
            bounds.Length == 2 && FieldValue(bounds[0], names, firstValue) is { } from && FieldValue(bounds[1], names, firstValue) is { } to && from > to);

    private static int? FieldValue(string value, string[] names, int firstValue)
    {
        if (int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number)) return number;
        var index = Array.FindIndex(names, name => name.Equals(value, StringComparison.OrdinalIgnoreCase));
        return index < 0 ? null : index + firstValue;
    }

    private string TimeText => Format.Time(DateTimeOffset.Now.Date.AddHours(Hour).AddMinutes(Minute));

    public DateTimeOffset? NextRun(DateTimeOffset? lastRun, DateTimeOffset now, TimeZoneInfo zone)
    {
        switch (Kind)
        {
            case ScheduleKind.Manual:
                return null;
            case ScheduleKind.Hourly:
                return (lastRun ?? now).AddHours(1);
            case ScheduleKind.Custom:
                return Cron is { } cron && Parse(cron) is { } expression ? expression.GetNextOccurrence(lastRun ?? now, zone) : null;
        }

        var latest = Enumerable.Range(-7, 8).Reverse().Select(offset => Slot(offset, now, zone)).OfType<DateTimeOffset>().FirstOrDefault(slot => slot <= now);
        if (lastRun is { } previous && latest != default && previous < latest) return latest;
        return Enumerable.Range(0, 8).Select(offset => Slot(offset, now, zone)).OfType<DateTimeOffset>().First(slot => slot > now);
    }

    public DateTimeOffset? FirstRunAfter(DateTimeOffset lastRun, TimeZoneInfo zone) => NextRun(lastRun, lastRun, zone);

    public IReadOnlyList<DateTimeOffset> UpcomingRuns(DateTimeOffset? lastRun, DateTimeOffset now, TimeZoneInfo zone, int count)
    {
        var runs = new List<DateTimeOffset>();
        var next = NextRun(lastRun, now, zone);
        while (next is { } run && runs.Count < count)
        {
            runs.Add(run);
            var after = run > now ? run : now;
            next = NextRun(after, after, zone);
        }

        return runs;
    }

    public bool IsDue(DateTimeOffset? lastRun, DateTimeOffset now, TimeZoneInfo zone) =>
        NextRun(lastRun, now, zone) is { } next && next <= now;

    private DateTimeOffset? Slot(int dayOffset, DateTimeOffset now, TimeZoneInfo zone)
    {
        var localNow = TimeZoneInfo.ConvertTime(now, zone);
        var day = localNow.Date.AddDays(dayOffset);
        if (Kind == ScheduleKind.Weekly && day.DayOfWeek != Weekday) return null;
        var local = day.AddHours(Hour).AddMinutes(Minute);
        while (zone.IsInvalidTime(local))
        {
            local = local.AddMinutes(1);
        }

        var offset = zone.IsAmbiguousTime(local) ? zone.GetAmbiguousTimeOffsets(local).Max() : zone.GetUtcOffset(local);
        return new DateTimeOffset(local, offset);
    }

    private static CronExpression? Parse(string cron) => CronExpression.TryParse(cron.Trim(), CronFormat.Standard, out var expression) ? expression : null;
}
