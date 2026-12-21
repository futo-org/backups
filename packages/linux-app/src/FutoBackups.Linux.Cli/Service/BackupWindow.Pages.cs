using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using XenoAtom.Terminal.UI.Controls;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Service;

internal sealed partial class BackupWindow
{
    private static CliJsonContext Json => CliJsonContext.Default;
    private RunView[] history = [];
    private SnapshotView[] snapshots = [];
    private EntryView[] entries = [];
    private CheckResult[] checks = [];
    private SnapshotView? snapshot;
    private readonly Stack<string> directories = new();
    private readonly List<(string Label, Action Open)> settings = [];

    private void Load()
    {
        revision++;
        snapshot = null;
        directories.Clear();
        Root.App?.Focus(List);
        if (Current == Page.Backups)
        {
            instructions.Text = status.Value is { SetUp: true } ? Text.CliTuiActions : Text.CliTuiSetupKeys;
            return;
        }

        Rows([]);
        instructions.Text = Text.CliTuiDetailKeys;
        if (Current == Page.Account)
        {
            Heading(Text.CliTuiAccountTitle);
            instructions.Text = Text.CliTuiFlows;
            Rows([Text.CliTuiSetup, Text.CliTuiLogin, Text.CliTuiAdd, Text.CliTuiVerify, Text.CliTuiLogout, Text.CliTuiUnlink]);
            return;
        }
        if (Current == Page.Doctor)
        {
            Heading(Text.CliTuiDoctorTitle);
            checks = [];
            Read([Verbs.Doctor], Json.Doctor, result =>
            {
                checks = result.Checks;
                Rows(checks.Select(check => Format(Text.CliTuiFile, check.Status, check.Id, check.Message)));
            });
            return;
        }

        if (Selected is not { } item)
        {
            Heading(Text.CliTuiNotSelected);
            return;
        }

        var name = item.Name;
        switch (Current)
        {
            case Page.History:
                Heading(Format(Text.CliTuiHistoryTitle, name));
                history = [];
                Read([Verbs.History, Verbs.Backup, name], Json.History, result =>
                {
                    history = result;
                    Rows(history.Select(run => Format(Text.CliTuiViewRun, Timestamp(run.FinishedAt), run.Kind, run.Status)));
                });
                break;
            case Page.Snapshots:
                Heading(Format(Text.CliTuiSnapshotsTitle, name));
                instructions.Text = Text.CliTuiSnapshotKeys;
                snapshots = [];
                Read([Verbs.Snapshots, Verbs.Backup, name], Json.Snapshots, result =>
                {
                    snapshots = result;
                    Rows(result.Select(s => Format(Text.CliTuiFile, Timestamp(s.Time), ShortId(s), Size(s.Bytes))));
                });
                break;
            case Page.Settings:
                Heading(Format(Text.CliTuiSettingsTitle, name));
                instructions.Text = Text.CliTuiSettingsHint;
                LoadSettings(name);
                break;
        }
    }

    private void Heading(string text) => groups[tabs.SelectedIndex].TopLeftText(Label(text));

    private void Rows(IEnumerable<string> rows)
    {
        List.Items.Clear();
        List.Items.AddRange(rows.Select(Safe));
        List.SelectedIndex = 0;
    }

    private void Read<T>(string[] args, JsonTypeInfo<ResultDocument<T>> type, Action<T> display)
    {
        var ticket = revision;
        Notify(Text.CliTuiLoading);
        execute(args, reply =>
        {
            if (ticket != revision) return;
            if (reply.Error is { } error)
            {
                Notify(error);
                return;
            }
            try
            {
                Notify(Text.CliTuiStatusReady);
                display(reply.Read(type));
                if (List.Items.Count == 0 && notice.Text == Text.CliTuiStatusReady) Notify(Text.CliTuiEmpty);
            }
            catch (JsonException)
            {
                Notify(Text.CliTuiBroken);
            }
        });
    }

    private static string Size(long? bytes) => bytes is { } value ? Core.Util.Format.Bytes(value) : Text.CliUnknownValue;
    private static string ShortId(SnapshotView item) => item.Id[..Math.Min(item.Id.Length, 10)];

    private void Browse()
    {
        if (snapshot is null)
        {
            if (At(snapshots, List.SelectedIndex) is not { } picked) return;
            snapshot = picked;
        }
        else
        {
            if (At(entries, List.SelectedIndex) is not { } entry) return;
            if (entry.Kind != Verbs.Directory)
            {
                Info(entry.Path, Text.CliTuiEntryDetail);
                return;
            }
            directories.Push(entry.Path);
        }
        LoadDirectory();
    }

    private void GoUp()
    {
        if (directories.TryPop(out _)) LoadDirectory();
        else Load();
    }

    private void LoadDirectory()
    {
        if (snapshot is null || Selected is not { } item) return;
        revision++;
        entries = [];
        Rows([]);
        directories.TryPeek(out var path);
        Heading(Format(Text.CliTuiSnapshot, ShortId(snapshot), path ?? Text.CliTuiFolderRoot));
        var args = new List<string> { Verbs.List, snapshot.Id, Verbs.Backup, item.Name };
        if (path is not null) args.AddRange([Verbs.EndFlags, path]);
        Read([.. args], Json.Entries, result =>
        {
            entries = result;
            Rows(entries.Select(entry => Format(Text.CliTuiFile, entry.Kind, entry.Path, Size(entry.Bytes))));
        });
    }

    private void Restore()
    {
        if (Selected is not { } item || (snapshot ?? At(snapshots, List.SelectedIndex)) is not { } source) return;
        var path = snapshot is null ? null : At(entries, List.SelectedIndex)?.Path;
        if (snapshot is not null && path is null) return;
        Prompt(Text.CliTuiDestination, Text.CliRestoreTarget, target =>
        {
            if (!Path.IsPathFullyQualified(target) || !Directory.Exists(target)) return Text.CliRestoreTarget;
            var args = new List<string> { Verbs.Restore, source.Id, Verbs.Backup, item.Name, Verbs.Target, target };
            if (path is not null) args.AddRange([Verbs.PathOption, path]);
            Confirm(Format(Text.CliTuiRestoreAsk, path ?? Text.CliTuiWhole, item.Name, ShortId(source), target), () =>
            {
                if (!connected) PromptCommand([.. args]);
                else
                {
                    Select(Page.Backups);
                    Change([.. args], Format(Text.CliTuiRestoreSuccess, item.Name));
                }
            });
            return null;
        });
    }

    private void LoadSettings(string name)
    {
        settings.Clear();
        var sections = new Queue<Action>();
        void Section<T>(string[] args, JsonTypeInfo<ResultDocument<T>> type, Action<T> build)
        {
            sections.Enqueue(() => Read([.. args, Verbs.Backup, name], type, result =>
            {
                var start = List.Items.Count;
                build(result);
                List.Items.AddRange(settings.Skip(start).Select(entry => Safe(entry.Label)));
                if (start == 0) List.SelectedIndex = 0;
                if (sections.TryDequeue(out var next)) next();
            }));
        }

        void Add(string label, Action action) => settings.Add((label, action));
        void Modify(string label, string[] args, string? literal = null)
        {
            string[] command = literal is null ? [.. args, Verbs.Backup, name]
                : [.. args, Verbs.Backup, name, Verbs.EndFlags, literal];
            Confirm(Format(Text.CliTuiChange, label, name), () => Change(command, Format(Text.CliTuiChanged, name)));
        }

        void Value(string label, string hint, params string[] args) => Add(label, () => Prompt(label, hint, value =>
        {
            Modify(Format(Text.CliTuiSetValue, label, value), args, value);
            return null;
        }));

        Section([Verbs.Schedule], Json.Schedule, scheme =>
            Value(Format(Text.CliTuiEditSchedule, scheme.Schedule), Text.CliTuiScheduleTip, Verbs.Schedule));
        Section([Verbs.RetentionCommand], Json.Retention, retention =>
        {
            var label = Format(Text.CliTuiEditRetention, retention.Summary);
            Add(label, () => Prompt(label, Text.CliInvalidRetention, value =>
            {
                if (BackupOptions.ParseRetention(value) is null) return Text.CliInvalidRetention;
                Confirm(Format(Text.CliTuiRetentionAsk, value, name), () =>
                    Change([Verbs.RetentionCommand, value, Verbs.Backup, name, Verbs.Yes], Format(Text.CliTuiChanged, name)));
                return null;
            }));
        });
        Section([Verbs.Settings, Verbs.Show], Json.Settings, prefs =>
        {
            var enabled = prefs.DiskSnapshots ? Verbs.On : Verbs.Off;
            var toggle = prefs.DiskSnapshots ? Verbs.Off : Verbs.On;
            Add(Format(Text.CliTuiDisk, enabled), () => Modify(Format(Text.CliTuiDisk, toggle), [Verbs.Settings, Verbs.DiskSnapshots, toggle]));
            var rate = prefs.BytesPerSecond == 0 ? Verbs.Off : Size(prefs.BytesPerSecond);
            var hours = string.IsNullOrEmpty(prefs.QuietHours) ? Verbs.Off : prefs.QuietHours;
            var limit = Format(Text.CliTuiRate, rate, hours);
            Add(limit, () => Prompt(limit, Text.CliTuiThrottleTip, value =>
            {
                try
                {
                    OperationSyntax.Throttle(value, null);
                }
                catch (CommandFailure failure)
                {
                    return failure.Message;
                }
                var question = value == Verbs.Off ? Text.CliTuiThrottleOffAsk : Format(Text.CliTuiThrottleAsk, value);
                Confirm(question, () => Change([Verbs.Settings, Verbs.Throttle, Verbs.Backup, name, Verbs.EndFlags, value], Text.CliTuiThrottleChanged));
                return null;
            }));
            Value(Format(Text.CliConnectionsLine, prefs.UploadConnections?.ToString(CultureInfo.CurrentCulture) ?? Verbs.Auto), Text.CliTuiParallel, Verbs.Settings, Verbs.UploadConnections);
            Value(Format(Text.CliReadLine, prefs.ReadConcurrency?.ToString(CultureInfo.CurrentCulture) ?? Verbs.Auto), Text.CliTuiParallel, Verbs.Settings, Verbs.ReadConcurrency);
            Value(Text.CliTuiFolderTitle, Text.CliTuiFolderTip, Verbs.Folders, Verbs.Add);
            Value(Text.CliTuiAddPattern, Text.CliTuiExclusionTip, Verbs.Excludes, Verbs.Add);
            Add(Text.CliTuiSupport, () => Modify(Text.CliTuiSupport, [Verbs.Support, Verbs.On]));
            Add(Text.CliTuiSupportOff, () => Modify(Text.CliTuiSupportOff, [Verbs.Support, Verbs.Off]));
            Add(Text.CliTuiLogs, () => Read([Verbs.Support, Verbs.Logs, Verbs.Backup, name], Json.Lines,
                logs => Info(Text.CliTuiLogs, logs.Length == 0 ? Text.CliTuiEmpty : string.Join(Environment.NewLine, logs))));
            Add(Text.CliTuiRename, () => Rename(name));
            Add(Text.CliTuiDetach, () => Confirm(Format(Text.CliTuiDetachAsk, name),
                () => PromptCommand([Verbs.BackupField, Verbs.Remove, name, Verbs.KeepRemote])));
            Add(Text.CliTuiDelete, () => Confirm(Format(Text.CliTuiDeleteAsk, name),
                () => PromptCommand([Verbs.BackupField, Verbs.Remove, name])));
        });
        void Paths(string verb, string template) => Section([verb], Json.Lines, paths =>
        {
            foreach (var path in paths)
            {
                var remove = Format(template, path);
                Add(remove, () => Modify(remove, [verb, Verbs.Remove], path));
            }
        });
        Paths(Verbs.Folders, Text.CliTuiRemoveFolder);
        Paths(Verbs.Excludes, Text.CliTuiRemovePattern);
        sections.Dequeue()();
    }

    private void Edit(int index)
    {
        if ((uint)index < (uint)settings.Count) settings[index].Open();
    }
}
