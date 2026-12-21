using System.Globalization;
using System.Text.Json.Serialization.Metadata;
using System.Threading.Channels;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Commands;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;

using XenoAtom.Terminal;
using XenoAtom.Terminal.Backends;
using XenoAtom.Terminal.UI;
using XenoAtom.Terminal.UI.Hosting;
using XenoAtom.Terminal.UI.Testing;

namespace FutoBackups.Linux.Cli.Tests;

public sealed class DashboardTests
{
    private static readonly DateTimeOffset Finished = DateTimeOffset.UnixEpoch;
    private static readonly BackupStatusView Item = new("night", "running", "Backing up", new RunView("backup", "complete",
        Finished.AddMinutes(-1), Finished, null, null, null, ReadMode: BackupReadMode.Mixed),
        Finished.AddDays(1), false, false, "backing-up", [], 68.8, 1024, true, 5);
    private static readonly StatusResult Status = new(true, ServiceState.Active, new HelperStatus(HelperState.Ready), null,
        [Item, Item with { Name = "home", Activity = null, Percent = null, Summary = "Backup complete" }]);

    private sealed class Screen : ITerminal, IDashboardScreen, IDisposable
    {
        public TextWriter Output { get; } = new StringWriter(CultureInfo.InvariantCulture);
        public TextWriter Error { get; } = new StringWriter(CultureInfo.InvariantCulture);
        public bool Available { get; set; }
        public bool Interactive => true;
        public bool Plain { get; private set; }
        public void UsePlainOutput() => Plain = true;
        public TerminalSession Open() => throw new InvalidOperationException();
        public Task<string?> ReadAsync(InputKind kind) => throw new InvalidOperationException();
        public void Dispose()
        {
            Output.Dispose();
            Error.Dispose();
        }
    }

    private sealed class Manager : IDisposable
    {
        private readonly TerminalInstance terminal = new(new InMemoryTerminalBackend(new TerminalSize(96, 24)));
        private DirectoryInfo? restoreFolder;
        public DirectoryInfo RestoreFolder => restoreFolder ??= Directory.CreateTempSubdirectory("restore here-");
        public BackupWindow View { get; }
        public List<string[]> Commands { get; } = [];
        public string[]? Foreground { get; private set; }
        public int Refreshes { get; private set; }
        public TerminalAppDriver Driver { get; }
        public string Text => Driver.Screen.GetText();
        public Action<DashboardReply>? Reply { get; private set; }

        public Manager()
        {
            View = new BackupWindow((args, reply) =>
            {
                Commands.Add(args);
                Reply = reply;
            }, () => Refreshes++, args => Foreground = args, TimeProvider.System);
            Driver = new TerminalAppDriver(new TerminalApp(View.Root, terminal, new TerminalAppOptions { HostKind = TerminalHostKind.Fullscreen }));
            Driver.Start();
            Driver.Tick();
            Update(Status);
        }

        public void Update(StatusResult value)
        {
            View.Update(value, true);
            Driver.Tick();
        }

        public void Respond<T>(T value, JsonTypeInfo<ResultDocument<T>> type)
        {
            Reply!(new(0, JsonRenderer.Serialize(value, type), null));
            Driver.Tick();
        }

        public void Dispose()
        {
            Driver.Dispose();
            terminal.Dispose();
            restoreFolder?.Delete(recursive: true);
        }
    }

    [Fact]
    public void ScreenTracksProgressAndSelectionAcrossUpdates()
    {
        using var ui = new Manager();
        Assert.Contains("68.8%", ui.Text, StringComparison.Ordinal);
        Assert.Contains("Snapshots 5", ui.Text, StringComparison.Ordinal);
        Assert.Contains("others live", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Down);
        Assert.DoesNotContain("68.8%", ui.Text, StringComparison.Ordinal);
        ui.Update(Status with { Backups = [Status.Backups![1], Item] });
        ui.Driver.SendKey('2');
        Assert.Equal(["history", "--backup", "home"], Assert.Single(ui.Commands));
        ui.Respond([Item.LastRun!], CliJsonContext.Default.History);
        Assert.Contains("complete", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Escape);
        ui.Driver.SendKey('q');
        Assert.True(ui.Driver.IsStopRequested);
    }

    [Theory]
    [InlineData('r', "run")]
    [InlineData('c', "cancel")]
    [InlineData('p', "pause")]
    public void ActionsRequireExplicitConfirmationForTheSelectedBackup(char key, string verb)
    {
        using var ui = new Manager();
        ui.Driver.SendKey(TerminalKey.Down);
        ui.Driver.SendKey(key);
        Assert.Contains("home", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Empty(ui.Commands);
        ui.Driver.SendKey(key);
        ui.Driver.SendKey(TerminalKey.Tab);
        ui.Driver.SendKey(TerminalKey.Enter);
        var command = Assert.Single(ui.Commands);
        Assert.Equal(verb, command[0]);
        Assert.Equal("home", CommandLine.Parse(command).Value(Verbs.Backup));
        Assert.Equal(key == 'r', command.Contains(Verbs.Detach));
    }

    [Fact]
    public void SnapshotNavigationRestoresAnExplicitPathToAConfirmedTarget()
    {
        using var ui = new Manager();
        var driver = ui.Driver;
        driver.SendKey('3');
        Assert.Equal(["snapshots", "--backup", "night"], Assert.Single(ui.Commands));
        ui.Respond([new SnapshotView("af5812", Finished, "host", ["/srv"], 1200)], CliJsonContext.Default.Snapshots);
        driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["ls", "af5812", "--backup", "night"], ui.Commands[^1]);
        ui.Respond([new EntryView("/srv", "directory", null, null)], CliJsonContext.Default.Entries);
        driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["ls", "af5812", "--backup", "night", "--", "/srv"], ui.Commands[^1]);
        ui.Respond([new EntryView("/srv/one file", "file", 1200, Finished)], CliJsonContext.Default.Entries);
        driver.SendKey('r');
        var target = ui.RestoreFolder.FullName;
        driver.SendText(target);
        driver.SendKey(TerminalKey.Enter);
        Assert.Contains("/srv/one file", ui.Text, StringComparison.Ordinal);
        Assert.Equal(3, ui.Commands.Count);
        driver.SendKey(TerminalKey.Tab);
        driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["restore", "af5812", "--backup", "night", "--target", target, "--path", "/srv/one file"], ui.Commands[^1]);
    }

    [Fact]
    public void StaleHistoryNeverReplacesTheDoctorPage()
    {
        using var ui = new Manager();
        ui.Driver.SendKey('2');
        var late = ui.Reply!;
        ui.Driver.SendKey('5');
        ui.Respond(new DoctorResult([new CheckResult("helper", "warning", "Live files")]), CliJsonContext.Default.Doctor);
        late(new(1, null, "late failure"));
        ui.Driver.Tick();
        Assert.DoesNotContain("late failure", ui.Text, StringComparison.Ordinal);
        Assert.Contains("Live files", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.F5);
        Assert.Equal(1, ui.Refreshes);
    }

    [Fact]
    public void NewBackupWizardValidatesTheNameAndConfirmsEveryArgument()
    {
        using var ui = new Manager();
        ui.Driver.SendKey('a');
        ui.Driver.SendText("bad name");
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Null(ui.Foreground);
        Assert.Contains("lower-case", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Escape);
        ui.Driver.SendKey('a');
        ui.Driver.SendText("cold-store");
        ui.Driver.SendKey(TerminalKey.Enter);
        foreach (var value in new[] { "/srv/cold store", "manual", "60d" })
        {
            ui.Driver.SendText(value);
            ui.Driver.SendKey(TerminalKey.Enter);
        }
        Assert.Empty(ui.Commands);
        ui.Driver.SendKey(TerminalKey.Tab);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["backup", "add", "cold-store", "--folder", "/srv/cold store", "--schedule", "manual", "--retention", "60d"],
            Assert.Single(ui.Commands));
    }

    [Fact]
    public void ArrowKeysChangeTabsAndControlCExitsWithoutCancellingAJob()
    {
        using var ui = new Manager();
        ui.Driver.SendKey(TerminalKey.Right);
        Assert.Equal(["history", "--backup", "night"], Assert.Single(ui.Commands));
        ui.Driver.SendKey(TerminalKey.Left);
        Assert.Contains("68.8%", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey('c', TerminalModifiers.Ctrl);
        Assert.True(ui.Driver.IsStopRequested);
        Assert.Single(ui.Commands);
    }

    [Fact]
    public void MissingRestoreDestinationStaysEditableUntilItExists()
    {
        using var ui = new Manager();
        ui.Driver.SendKey('3');
        ui.Respond([new SnapshotView("abcd1234", Finished, "host", ["/"], 14)], CliJsonContext.Default.Snapshots);
        ui.Driver.SendKey('r');
        var target = Path.Combine(ui.RestoreFolder.FullName, "missing");
        ui.Driver.SendText(target);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Contains(Text.CliRestoreTarget, ui.Text, StringComparison.Ordinal);
        Assert.Contains("missing", ui.Text, StringComparison.Ordinal);
        Assert.Single(ui.Commands);
        Directory.CreateDirectory(target);
        ui.Driver.SendKey(TerminalKey.Enter);
        ui.Driver.SendKey(TerminalKey.Tab);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["restore", "abcd1234", "--backup", "night", "--target", target], ui.Commands[^1]);
    }

    [Fact]
    public void LongRestorePathsCanBeReviewedWithoutHidingTheCancelButton()
    {
        using var ui = new Manager();
        ui.Driver.Resize(40, 12);
        ui.Driver.SendKey('3');
        ui.Respond([new SnapshotView("abcd1234", Finished, "host", ["/"], 14)], CliJsonContext.Default.Snapshots);
        ui.Driver.SendKey('r');
        var target = ui.RestoreFolder.CreateSubdirectory(string.Concat(Enumerable.Repeat("long folder/", 23)) + "destination");
        ui.Driver.SendText(target.FullName);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Contains("Cancel", ui.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("destination", ui.Text, StringComparison.Ordinal);
        for (var i = 0; i < 12; i++) ui.Driver.SendKey(TerminalKey.Down);
        Assert.Contains("destination", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Single(ui.Commands);
    }

    [Fact]
    public void SettingsEditTheScheduleOfTheSelectedBackup()
    {
        using var ui = new Manager();
        var driver = ui.Driver;
        driver.SendKey(TerminalKey.Down);
        driver.SendKey('4');
        var json = CliJsonContext.Default;
        ui.Respond(new ScheduleView("manual", false), json.Schedule);
        ui.Respond(new RetentionView("never", "Keep all", false), json.Retention);
        ui.Respond(new SettingsView(0, "", null, null, true), json.Settings);
        ui.Respond(["/srv"], json.Lines);
        ui.Respond([], json.Lines);
        Assert.Contains("/srv", ui.Text, StringComparison.Ordinal);
        Assert.All(ui.Commands, args => Assert.Equal("home", CommandLine.Parse(args).Value(Verbs.Backup)));
        driver.SendKey(TerminalKey.Enter);
        driver.SendText("daily@02:00");
        driver.SendKey(TerminalKey.Enter);
        Assert.Equal(5, ui.Commands.Count);
        driver.SendKey(TerminalKey.Tab);
        driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["schedule", "--backup", "home", "--", "daily@02:00"], ui.Commands[^1]);
        var parsed = CommandLine.Parse(["--json", .. ui.Commands[^1]]);
        Assert.Null(parsed.Error);
        Assert.Equal(["daily@02:00"], parsed.Arguments);
    }

    [Theory]
    [InlineData("500")]
    [InlineData("off")]
    public void UploadLimitExplainsTheMachineWideChangeBeforeApplyingIt(string rate)
    {
        using var ui = new Manager();
        var driver = ui.Driver;
        driver.SendKey('4');
        var json = CliJsonContext.Default;
        ui.Respond(new ScheduleView("manual", false), json.Schedule);
        ui.Respond(new RetentionView("never", "Keep all", false), json.Retention);
        ui.Respond(new SettingsView(1000, "08:00-18:00", null, null, true), json.Settings);
        ui.Respond(["/srv"], json.Lines);
        ui.Respond([], json.Lines);
        for (var i = 0; i < 3; i++) driver.SendKey(TerminalKey.Down);
        driver.SendKey(TerminalKey.Enter);
        Assert.Contains("clear quiet hours for all backups", ui.Text, StringComparison.OrdinalIgnoreCase);
        driver.SendText(rate);
        driver.SendKey(TerminalKey.Enter);
        Assert.Contains("clear quiet hours for all backups", ui.Text, StringComparison.OrdinalIgnoreCase);
        Assert.Contains(rate == "off" ? "turn off" : "500 KiB/s", ui.Text, StringComparison.Ordinal);
        Assert.Equal(5, ui.Commands.Count);
        driver.SendKey(TerminalKey.Tab);
        driver.SendKey(TerminalKey.Enter);
        Assert.Equal(["settings", "throttle", "--backup", "night", "--", rate], ui.Commands[^1]);
    }

    [Fact]
    public void FirstSetupLeavesTheWindowOnlyAfterConfirmingThePrivacyWarning()
    {
        using var ui = new Manager();
        ui.Update(Status with { SetUp = false, Backups = null });
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Contains("recovery key", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.Null(ui.Foreground);
        ui.Driver.SendKey(TerminalKey.Enter);
        ui.Driver.SendKey(TerminalKey.Tab);
        ui.Driver.SendKey(TerminalKey.Enter);
        Assert.NotNull(ui.Foreground);
        Assert.Equal(["setup"], ui.Foreground);
        Assert.True(ui.Driver.IsStopRequested);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WatchesSplitRepliesAndFallsBackToLocalStatusWhenTheServiceIsDown(bool available)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        limit.CancelAfter(TimeSpan.FromSeconds(5));
        var events = Channel.CreateUnbounded<Action>();
        var calls = new List<string[]>();
        var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var command = CommandLine.Parse(["tui", "-b", "night"]);
        async Task<int> Run(string[] args, CommandLine request, CommandTerminal io)
        {
            calls.Add(args);
            if (request.Has(Verbs.Follow) && !available)
            {
                JsonRenderer.Error(io.Output, Verbs.Failed, Text.CliServiceRequired);
                return ExitCode.Failed;
            }
            var line = JsonRenderer.Serialize(Status, CliJsonContext.Default.Status);
            io.Output.Write(line[..16]);
            io.Output.WriteLine(line[16..]);
            if (available)
            {
                await Task.Delay(Timeout.InfiniteTimeSpan, io.Disconnected).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                stopped.SetResult();
            }
            return ExitCode.Done;
        }

        StatusResult? result = null;
        var connected = false;
        await using (var client = new DashboardClient(Run, command, limit.Token))
        {
            client.Start(action => events.Writer.TryWrite(action), (state, live) => (result, connected) = (state, live), Assert.Fail);
            var update = await events.Reader.ReadAsync(limit.Token);
            update();
            Assert.Equal(available, connected);
            Assert.Equal("night", result?.Backups?[0].Name);
            Assert.Equal(["status", "--json", "--follow", "--backup", "night"], calls[0]);
            if (!available) Assert.Equal(["status", "--backup", "night", "--json"], calls[1]);
        }
        if (available) Assert.True(stopped.Task.IsCompletedSuccessfully);
    }

    [Fact]
    public void ResizeHelpAndControlCharactersStayInTheUi()
    {
        using var ui = new Manager();
        ui.Update(Status with { Backups = [Item with { Summary = "\u001b[2J\n" + new string('X', 100) }] });
        ui.Driver.Resize(40, 12);
        Assert.Contains("FUTO Backups", ui.Text, StringComparison.Ordinal);
        Assert.Contains("Q Quit", ui.Text, StringComparison.Ordinal);
        Assert.Contains("A Add", ui.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("\u001b[2J", ui.Text, StringComparison.Ordinal);
        ui.Driver.Resize(100, 25);
        ui.Driver.SendKey('?');
        Assert.Contains("Keyboard guide", ui.Text, StringComparison.Ordinal);
        ui.Driver.SendKey(TerminalKey.Escape);
        Assert.False(ui.Driver.IsStopRequested);
        Assert.DoesNotContain("Keyboard guide", ui.Text, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("DUMB", false)]
    [InlineData("unknown", false)]
    [InlineData("xterm-256color", true)]
    public void RequiresATerminalType(string? term, bool supported) => Assert.Equal(supported, Dashboard.Supports(term));

    [Theory]
    [InlineData("dashboard", false, false)]
    [InlineData("dashboard --json", true, true)]
    [InlineData("tui", false, false)]
    [InlineData("tui --json", true, true)]
    [InlineData("tui --non-interactive", false, true)]
    [InlineData("status --follow --non-interactive", false, true)]
    [InlineData("status --follow --json", true, true)]
    public async Task RedirectsAndScriptsNeverOpenAScreen(string input, bool json, bool capable)
    {
        using var screen = new Screen { Available = capable };
        var app = new CliApp(screen, () => 0, "test", (_, command, io) =>
        {
            Assert.Equal(Verbs.Status, command.Verb);
            Assert.Equal(json, command.Json);
            Assert.Equal(input.StartsWith("status", StringComparison.Ordinal), command.Has(Verbs.Follow));
            io.Output.WriteLine("plain");
            return Task.FromResult(0);
        });
        Assert.Equal(0, await app.RunAsync(input.Split(' '), TestContext.Current.CancellationToken));
        Assert.Equal(json || input.Contains("--non-interactive", StringComparison.Ordinal), screen.Plain);
        Assert.Equal("plain\n", screen.Output.ToString());
    }
}
