using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;

namespace FutoBackups.Linux.Cli.Syntax;

internal static class OperationSyntax
{
    public static bool Valid(string? verb, string[] arguments, IReadOnlyDictionary<string, List<string>> flags)
    {
        if (flags.ContainsKey(Verbs.All) && (verb != Verbs.Run || flags.ContainsKey(Verbs.Backup))) return false;
        if ((flags.ContainsKey(Verbs.Existing) || flags.ContainsKey(Verbs.RunNow)) &&
            (verb != Verbs.BackupField || arguments is not [Verbs.Add, _])) return false;
        if (verb is Verbs.BackupField or Verbs.Backups && flags.ContainsKey(Verbs.Backup)) return false;
        if (flags.TryGetValue(Verbs.Backup, out var names) && (names.Count != 1 || !BackupOptions.ValidName(names[0]))) return false;
        if ((flags.ContainsKey(Verbs.Target) || flags.ContainsKey(Verbs.PathOption)) && verb != Verbs.Restore) return false;
        if (flags.ContainsKey(Verbs.Limit) && verb != Verbs.History) return false;
        if (flags.ContainsKey(Verbs.QuietHours) && (verb != Verbs.Settings || arguments is not [Verbs.Throttle, _])) return false;
        if ((flags.ContainsKey(Verbs.Runs) || flags.ContainsKey(Verbs.Share) || flags.ContainsKey(Verbs.IncludePaths)) &&
            (verb != Verbs.Support || arguments is not [Verbs.On])) return false;
        if ((flags.ContainsKey(Verbs.Image) || flags.ContainsKey(Verbs.Theme)) && verb != Verbs.SpeedTest) return false;
        if (flags.TryGetValue(Verbs.Theme, out var themes) && (!flags.ContainsKey(Verbs.Image) || themes is not [Verbs.Dark or Verbs.Light])) return false;
        return verb switch
        {
            Verbs.Backups => arguments.Length == 0,
            Verbs.BackupField => arguments is [Verbs.BackupList] || arguments is [Verbs.Add, var name] && BackupOptions.ValidName(name)
                && (flags.ContainsKey(Verbs.Folder) || flags.ContainsKey(Verbs.Existing)),
            Verbs.Run or Verbs.Snapshots or Verbs.History or Verbs.Pause or Verbs.Resume => arguments.Length == 0,
            Verbs.Schedule or Verbs.RetentionCommand => arguments.Length <= 1,
            Verbs.List => arguments.Length is 1 or 2,
            Verbs.Restore => arguments.Length == 1 && flags.ContainsKey(Verbs.Target),
            Verbs.Key => arguments is [Verbs.Show or Verbs.Verify],
            Verbs.Settings => arguments is [Verbs.Show] or [Verbs.Throttle or Verbs.UploadConnections or Verbs.ReadConcurrency, _]
                or [Verbs.DiskSnapshots, Verbs.On or Verbs.Off],
            Verbs.Support => arguments is [Verbs.On or Verbs.Off or Verbs.Logs],
            Verbs.SpeedTest => arguments.Length == 0 && !flags.ContainsKey(Verbs.Backup),
            Verbs.Excludes when arguments is [Verbs.Reset] => true,
            Verbs.Folders or Verbs.Excludes => arguments is [] or [Verbs.Add or Verbs.Remove, _, ..],
            _ => false,
        };
    }

    public static int Count(string? value, int fallback, int maximum, string message) => value is null
        ? fallback
        : int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var count) && count > 0 && count <= maximum
            ? count : throw CommandFailure.Usage(message);

    public static int? Parallelism(string value)
    {
        if (value == Verbs.Auto) return null;
        if (int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var count) && AppConfig.ParallelismChoices.Contains(count))
        {
            return count;
        }

        throw CommandFailure.Usage(string.Format(CultureInfo.CurrentCulture, Text.CliBadParallelism,
            string.Join(", ", AppConfig.ParallelismChoices), Verbs.Auto));
    }

    public static Throttle Throttle(string value, string? range)
    {
        if (value == Verbs.Off && range is null) return FutoBackups.Core.State.Throttle.Unthrottled;
        if (range is not null && (QuietHours.Parse(range) is not { } hours || hours.Text != range))
        {
            throw CommandFailure.Usage(Text.CliBadQuietHours);
        }

        if (!long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var rate) || rate is <= 0 or > UploadLimit.MaxKilobytesPerSecond)
        {
            throw CommandFailure.Usage(string.Format(CultureInfo.CurrentCulture, Text.CliBadRate, UploadLimit.MaxKilobytesPerSecond, Verbs.Off));
        }

        return new Throttle(UploadLimit.BytesPerSecond(rate.ToString(CultureInfo.InvariantCulture)), range ?? string.Empty);
    }
}
