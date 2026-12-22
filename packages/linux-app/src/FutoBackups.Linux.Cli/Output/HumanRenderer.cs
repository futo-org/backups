using System.Globalization;

using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal static class HumanRenderer
{
    public static string[] HelpLines() =>
    [
        Format(Text.CliUsageHelp, Verbs.Executable),
        string.Empty,
        Entry(Verbs.Version, Text.CliVersionHelp),
        Entry(Verbs.Setup, Text.CliSetupHelp),
        Entry(Verbs.Login, Text.CliLoginHelp),
        Entry(Verbs.Logout, Text.CliLogoutHelp),
        Entry(Verbs.Status, Text.CliStatusHelp),
        Entry(Verbs.Tui, Text.CliTuiHelp),
        Entry(Verbs.Dashboard, Text.CliDashboardHelp),
        Entry(Verbs.Doctor, Text.CliDoctorHelp),
        Entry(Verbs.Daemon, Text.CliDaemonHelp),
        Entry(Verbs.Follow, Text.CliFollowHelp),
        Entry(Verbs.StartService, Text.CliStartServiceHelp),
        Entry(Format(Text.CliHelpOptionValue, Verbs.Status, Verbs.Check), Format(Text.CliCheckHelp, Verbs.Status)),
        string.Empty,
        Entry(Verbs.Backups, Text.CliBackupListHelp),
        Entry(string.Join(' ', Verbs.BackupField, Verbs.Remove, Verbs.BackupName), Text.CliRemoveHelp),
        Entry(Verbs.KeepRemote, Text.CliKeepRemoteHelp),
        Entry(string.Join(' ', Verbs.BackupField, Verbs.Rename, Verbs.OldName, Verbs.NewName), Text.CliRenameHelp),
        Entry(Verbs.Unlink, Text.CliUnlinkHelp),
        Entry(string.Join(' ', Verbs.BackupField, Verbs.BackupList), Text.CliBackupListHelp),
        Entry(string.Join(' ', Verbs.BackupField, Verbs.Add, Verbs.BackupName), Text.CliBackupAddHelp),
        Option(Verbs.Existing, Verbs.RepositoryValue, Text.CliAddOptions),
        Entry(Verbs.RunNow, Text.CliRunNowHelp),
        Entry(Verbs.Run, Text.CliRunHelp),
        Entry(Verbs.Detach, Text.CliDetachHelp),
        Entry(Verbs.Cancel, Text.CliCancelHelp),
        Entry(Verbs.All, Text.CliRunAllHelp),
        Entry(Verbs.History, Text.CliHistoryHelp),
        Entry(Verbs.Snapshots, Text.CliSnapshotsHelp),
        Entry(Verbs.List, Text.CliListHelp),
        Entry(Verbs.Restore, Text.CliRestoreHelp),
        Entry(Verbs.Schedule, Text.CliShowScheduleHelp),
        Entry(Verbs.Pause, Text.CliPauseHelp),
        Entry(Verbs.Resume, Text.CliResumeHelp),
        Entry(Verbs.Folders, Text.CliFoldersHelp),
        Entry(Verbs.Excludes, Text.CliExcludesHelp),
        Entry(Verbs.RetentionCommand, Text.CliShowRetentionHelp),
        Entry(Verbs.Settings, Text.CliSettingsHelp),
        Entry(Verbs.SpeedTest, Text.CliSpeedTestHelp),
        Option(Verbs.Image, Verbs.PathValue, Text.CliSpeedTestImageHelp),
        Option(Verbs.Theme, Verbs.ThemeValue, Text.CliSpeedTestThemeHelp),
        Entry(Verbs.Support, Text.CliSupportHelp),
        Entry(Verbs.Key, Text.CliKeyHelp),
        string.Empty,
        Text.CliSetupOptionsHelp,
        Option(Verbs.DeviceName, Verbs.BackupName, Text.CliDeviceHelp),
        Option(Verbs.ServerOption, Verbs.UrlValue, Text.CliServerHelp),
        Entry(Verbs.AcceptTelemetry, Text.CliTelemetryHelp),
        Option(Verbs.ImportKey, Verbs.PathValue, Text.CliImportHelp),
        Option(Verbs.SaveKey, Verbs.PathValue, Text.CliSaveHelp),
        Entry(Verbs.ReconnectExisting, Text.CliReconnectHelp),
        Option(Verbs.Name, Verbs.BackupName, Text.CliNameHelp),
        Option(Verbs.Folder, Verbs.PathValue, Text.CliFolderHelp),
        Option(Verbs.Exclude, Verbs.PatternValue, Text.CliExcludeHelp),
        Entry(Verbs.NoDefaults, Text.CliNoDefaultsHelp),
        Option(Verbs.ScheduleOption, Verbs.ScheduleValue, Text.CliScheduleHelp),
        Option(Verbs.Retention, Verbs.PresetValue, Text.CliRetentionHelp),
        string.Empty,
        Text.CliGlobalOptionsHelp,
        Entry(Format(Text.CliHelpAliases, Verbs.ShortHelp, Verbs.Help), Text.CliHelpHelp),
        Entry(Verbs.VersionFlag, Text.CliVersionHelp),
        Entry(Verbs.Json, Format(Text.CliJsonHelp, Verbs.NonInteractive)),
        Entry(Verbs.NonInteractive, Text.CliNonInteractiveHelp),
        Entry(Verbs.Yes, Text.CliYesHelp),
        Entry(Format(Text.CliHelpOptionValue, Format(Text.CliHelpAliases, Verbs.ShortBackup, Verbs.Backup), Verbs.BackupName), Text.CliBackupHelp),
        Entry(Format(Text.CliHelpOptionValue, Verbs.Wait, Verbs.WaitSeconds), Text.CliWaitHelp),
        Entry(Verbs.EndFlags, Text.CliEndFlagsHelp),
    ];

    public static void Help(TextWriter output, string[] lines)
    {
        foreach (var line in lines) output.WriteLine(line);
    }

    public static void Status(TextWriter output, StatusResult result)
    {
        output.WriteLine(result.SetUp ? Text.CliStatusSetUp : Text.CliStatusNotSetUp);
        output.WriteLine(DiagnosticText.Service(result.Service));
        output.WriteLine(DiagnosticText.Helper(result.Helper));
        if (result.Hint is not null) output.WriteLine(result.Hint);
        foreach (var backup in result.Backups ?? [])
        {
            output.WriteLine(OperationOutput.Safe(Format(Text.CliRunNamed, backup.Name, backup.Summary)));
            if (backup.LastRun is { } last)
            {
                output.WriteLine(Format(Text.CliLastBackupTime, OperationOutput.Timestamp(last.FinishedAt), last.Status));
                if (OperationOutput.Source(last.ReadMode) is { } source) output.WriteLine(source);
            }

            if (backup.NextRun is { } next)
            {
                output.WriteLine(Format(backup.Overdue ? Text.CliBackupOverdue : Text.CliNextBackupTime, Core.Util.Format.Absolute(next)));
            }
            else if (backup.Paused) output.WriteLine(Text.NextBackupPaused);

            if (backup.WaitingFor.Length > 0) output.WriteLine(Format(Text.ConditionWaitingFor, string.Join(' ', backup.WaitingFor)));
        }
    }

    public static IEnumerable<string> BackupLines(BackupView view)
    {
        var schedule = view.Paused ? Format(Text.CliSchedulePaused, view.Schedule) : view.Schedule;
        yield return Format(Text.CliBackupDescription, view.Name, schedule, view.RepositoryId);
        yield return view.LastRun is { } last
            ? Format(Text.CliLastBackupTime, OperationOutput.Timestamp(last.FinishedAt), last.Status)
            : Text.CliNeverRun;
        yield return StorageLine(view.StoredBytes, view.Estimated, view.SnapshotCount);
    }

    public static string StorageLine(long? bytes, bool? estimated, int? count)
    {
        var size = bytes is >= 0 ? Core.Util.Format.Bytes(bytes) : Text.CliUnknownValue;
        return Format(Text.CliStorageLine, estimated == true ? Format(Text.CliStorageEstimate, size) : size,
            count?.ToString(CultureInfo.CurrentCulture) ?? Text.CliUnknownValue);
    }

    public static IEnumerable<string> SpeedTestLines(SpeedTestResult result)
    {
        var rows = SpeedTestRow.For(result.Upload, result.Download, result.Connections, Text.SpeedTestNotMeasured);
        string[][] table = [[Text.SpeedTestConnections, Text.SpeedTestUpload, Text.SpeedTestDownload], .. rows.Select(row => (string[])[row.ConnectionsText, row.Upload, row.Download])];
        var widths = Enumerable.Range(0, table[0].Length).Select(column => table.Max(cells => cells[column].Length)).ToArray();

        yield return Format(Text.CliRunNamed, Text.SpeedTestUpload.PadRight(widths[0]), SpeedTestText.Headline(result.Upload) ?? Text.SpeedTestNotMeasured);
        yield return Format(Text.CliRunNamed, Text.SpeedTestDownload.PadRight(widths[0]), SpeedTestText.Headline(result.Download) ?? Text.SpeedTestNotMeasured);
        if (SpeedTestText.Latency(result) is { } latency) yield return latency;
        if (SpeedTestText.LoadedLatency(result) is { } loadedLatency) yield return loadedLatency;
        yield return string.Empty;
        yield return Line(table[0], string.Empty);
        foreach (var (row, cells) in rows.Zip(table.Skip(1))) yield return Line(cells, row.IsYourSetting ? Text.SpeedTestYourSetting : string.Empty);
        yield return string.Empty;
        yield return Text.SpeedTestRealBackups;

        string Line(string[] cells, string mark) =>
            cells.Select((cell, column) => cell.PadRight(widths[column])).Append(mark)
                .Aggregate((left, right) => Format(Text.CliRunNamed, left, right)).TrimEnd();
    }

    public static void Doctor(TextWriter output, DoctorResult result)
    {
        foreach (var check in result.Checks)
        {
            output.WriteLine(Format(Text.CliDoctorLine, check.Id, check.Status, check.Message));
        }
    }

    private static string Option(string flag, string value, string sentence) =>
        Entry(Format(Text.CliHelpOptionValue, flag, value), sentence);

    private static string Entry(string syntax, string sentence) => Format(Text.CliHelpEntry, syntax, sentence);

    private static string Format(string text, params object[] values) => string.Format(CultureInfo.CurrentCulture, text, values);
}
