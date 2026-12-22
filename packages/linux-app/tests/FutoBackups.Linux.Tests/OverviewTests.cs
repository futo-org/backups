using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;

using FutoBackups.Core.Models;
using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Restic;
using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.State;
using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation;
using FutoBackups.Presentation.Mock;
using FutoBackups.Presentation.ViewModels;
using FutoBackups.ResticWrapper;

namespace FutoBackups.Linux.Tests;

[Collection(nameof(MainLoop))]
public sealed class OverviewTests : IAsyncDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-overview-").FullName;
    private readonly List<AppModel> models = [];
    private readonly string? temporary = Environment.GetEnvironmentVariable("TMPDIR");

    public OverviewTests() => Environment.SetEnvironmentVariable("TMPDIR", directory);

    public async ValueTask DisposeAsync()
    {
        await MockModelTeardown.ShutDownAsync(models, temporary);
        Directory.Delete(directory, true);
    }

    [Fact]
    public async Task ATimeEditCommitsTheScheduleOnceWhenThePopoverCloses()
    {
        using var overview = await OverviewAsync(Schedule.Daily(9, 30));
        var schedules = new CountingSchedule(overview);
        var draft = new TimeDraft(() => overview.ScheduleTime, schedules.Set);

        draft.Open(twelve: false);
        foreach (var hour in new[] { 10, 11, 12, 13 })
        {
            draft.SetHour(hour);
        }

        draft.SetMinute(35);
        draft.SetMinute(40);
        draft.Close();
        draft.Close();

        Assert.Equal(1, schedules.Sets);
        Assert.Equal(1, schedules.ConfigChanges);
        Assert.Equal(new TimeSpan(13, 40, 0), overview.ScheduleTime);
        Assert.Equal(ScheduleKind.Daily, overview.Model.Config.Schedule.Kind);
    }

    [Fact]
    public async Task ClosingThePopoverWithoutAChangeWritesNothing()
    {
        using var overview = await OverviewAsync(Schedule.Daily(9, 30));
        var schedules = new CountingSchedule(overview);
        var draft = new TimeDraft(() => overview.ScheduleTime, schedules.Set);

        draft.Open(twelve: false);
        draft.SetHour(11);
        draft.SetHour(9);
        draft.Close();
        draft.SetMinute(10);
        draft.Close();

        Assert.Equal(0, schedules.Sets);
        Assert.Equal(0, schedules.ConfigChanges);
        Assert.Equal(new TimeSpan(9, 30, 0), overview.ScheduleTime);
    }

    [Fact]
    public async Task EachOpenAndCloseCommitsAtMostOnce()
    {
        using var overview = await OverviewAsync(Schedule.Daily(9, 30));
        var schedules = new CountingSchedule(overview);
        var draft = new TimeDraft(() => overview.ScheduleTime, schedules.Set);

        draft.Open(twelve: true);
        Assert.Equal((9, false), (draft.Hour, draft.Pm));
        draft.SetPm(true);
        draft.Close();
        draft.Open(twelve: true);
        Assert.Equal((9, true), (draft.Hour, draft.Pm));
        draft.SetHour(12);
        draft.SetPm(false);
        draft.Close();

        Assert.Equal(2, schedules.Sets);
        Assert.Equal(2, schedules.ConfigChanges);
        Assert.Equal(new TimeSpan(0, 30, 0), overview.ScheduleTime);
    }

    [Fact]
    public void ARejectedTimeStaysShownUntilTheErrorClearsOrTheValueChanges()
    {
        var stored = new TimeSpan(22, 0, 0);
        var failed = false;
        var draft = new TimeDraft(() => stored, _ => failed = true, () => failed);

        draft.Open(twelve: false);
        draft.SetHour(23);
        draft.Close();

        Assert.Equal(new TimeSpan(23, 0, 0), draft.Shown);
        draft.FailureChanged();
        Assert.Equal(new TimeSpan(23, 0, 0), draft.Shown);
        failed = false;
        draft.FailureChanged();
        Assert.Equal(stored, draft.Shown);

        failed = true;
        draft.Open(twelve: false);
        draft.SetMinute(15);
        draft.Close();
        Assert.Equal(new TimeSpan(22, 15, 0), draft.Shown);
        stored = new TimeSpan(6, 0, 0);
        draft.StoredChanged();
        Assert.Equal(stored, draft.Shown);
    }

    [Fact]
    public void TheClockFollowsTheDesktopSettingThenTheLocale()
    {
        Assert.True(ClockFormat.IsTwelveHour("12h", "HH:mm"));
        Assert.False(ClockFormat.IsTwelveHour("24h", "h:mm tt"));
        Assert.True(ClockFormat.IsTwelveHour(null, "h:mm tt"));
        Assert.False(ClockFormat.IsTwelveHour(null, "HH:mm"));
        Assert.False(ClockFormat.IsTwelveHour(null, "HH 'h' mm"));
        Assert.False(ClockFormat.IsTwelveHour("", CultureInfo.InvariantCulture.DateTimeFormat.ShortTimePattern));
    }

    [Fact]
    public async Task TheDesktopClockDefaultTakesPrecedenceOverTheLocale()
    {
        var schemaPath = Path.Combine(directory, ClockFormat.Schema + ".gschema.xml");
        File.WriteAllText(schemaPath, """
            <schemalist>
              <schema id="org.gnome.desktop.interface" path="/org/gnome/desktop/interface/">
                <key name="clock-format" type="s"><default>'24h'</default></key>
              </schema>
            </schemalist>
            """);
        using var compile = Process.Start(new ProcessStartInfo("glib-compile-schemas") { ArgumentList = { directory } })!;
        await compile.WaitForExitAsync(TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        Assert.Equal(0, compile.ExitCode);
        using var source = Gio.SettingsSchemaSource.NewFromDirectory(directory, null, false);
        using var schema = source.Lookup(ClockFormat.Schema, false)!;
        using var backend = Gio.Functions.MemorySettingsBackendNew();
        using var clock = Gio.Settings.NewFull(schema, backend, null);
        var culture = CultureInfo.GetCultureInfo("en-US");

        Assert.Null(clock.GetUserValue(ClockFormat.Key));
        Assert.True(TimeEntry.Twelve(null, culture));
        Assert.False(TimeEntry.Twelve(clock, culture));

        Assert.True(clock.SetString(ClockFormat.Key, "12h"));
        Assert.True(TimeEntry.Twelve(clock, CultureInfo.InvariantCulture));
    }

    [Fact]
    public void TimesAreFormattedForTheClockInUse()
    {
        var culture = CultureInfo.GetCultureInfo("en-US");

        Assert.Equal("07:05", ClockFormat.Format(new TimeSpan(7, 5, 0), false, culture));
        Assert.Equal("7:05 AM", ClockFormat.Format(new TimeSpan(7, 5, 0), true, culture));
        Assert.Equal("12:00 AM", ClockFormat.Format(TimeSpan.Zero, true, culture));
        Assert.Equal("12:30 PM", ClockFormat.Format(new TimeSpan(12, 30, 0), true, culture));
        Assert.Equal("AM", ClockFormat.Designator(false, CultureInfo.InvariantCulture));
        Assert.Equal(new[] { 0, 1, 11, 12, 13, 23 }, new[] { (12, false), (1, false), (11, false), (12, true), (1, true), (11, true) }.Select(time => ClockFormat.TwentyFourHour(time.Item1, time.Item2)));
    }

    [Fact]
    public async Task AnInvalidCronKeepsTheTypedTextAndShowsTheError()
    {
        using var overview = await OverviewAsync(Schedule.Custom(Schedule.ExampleCron));
        var entry = new Entry();
        var field = Field(overview, entry);
        field.StoredChanged();
        Assert.Equal(Schedule.ExampleCron, entry.Text);

        entry.Type(field, "every day at noon");
        field.Commit();
        field.Left();
        overview.Model.Tick();
        field.StoredChanged();

        Assert.Equal("every day at noon", entry.Text);
        Assert.True(field.IsHoldingTypedText);
        Assert.True(overview.HasCronMessage);
        Assert.Equal(Text.ScheduleCronInvalid, overview.CronMessage);
        Assert.Equal(StatusTint.Critical, overview.CronMessageTint);
        Assert.Equal(Schedule.ExampleCron, overview.Model.Config.Schedule.Cron);
    }

    [Fact]
    public async Task AValidCronIsSavedAndClearsTheError()
    {
        using var overview = await OverviewAsync(Schedule.Custom(Schedule.ExampleCron));
        var entry = new Entry();
        var field = Field(overview, entry);
        field.StoredChanged();
        entry.Type(field, "nonsense");
        field.Commit();

        entry.Type(field, "30 4 * * *");
        field.Left();

        Assert.Equal("30 4 * * *", overview.Model.Config.Schedule.Cron);
        Assert.Equal("30 4 * * *", entry.Text);
        Assert.False(field.IsHoldingTypedText);
        Assert.False(overview.HasCronMessage);
    }

    [Fact]
    public async Task ACommitSaysWhetherItSubmittedSoAnotherInvalidEntryIsAnnouncedAgain()
    {
        using var overview = await OverviewAsync(Schedule.Custom(Schedule.ExampleCron));
        var entry = new Entry();
        var field = Field(overview, entry);
        field.StoredChanged();

        Assert.False(field.Commit());
        entry.Type(field, "bad");
        Assert.True(field.Commit());
        Assert.False(field.Commit());
        entry.Type(field, "worse");
        Assert.True(field.Commit());
        Assert.Equal(Text.ScheduleCronInvalid, overview.CronMessage);
    }

    [Fact]
    public async Task EditingTheCronInTheFieldKeepsTheWeeklyDayAndTime()
    {
        using var overview = await OverviewAsync(Schedule.Weekly(DayOfWeek.Tuesday, 9, 30));
        overview.ScheduleIndex = (int)ScheduleKind.Custom;
        var entry = new Entry();
        var field = Field(overview, entry);
        field.StoredChanged();

        entry.Type(field, "15 2 * * *");
        field.Left();
        overview.ScheduleIndex = (int)ScheduleKind.Weekly;

        Assert.Equal(Schedule.Weekly(DayOfWeek.Tuesday, 9, 30) with { Cron = "15 2 * * *" }, overview.Model.Config.Schedule);
    }

    [Fact]
    public async Task TheCronRowIsNotOverwrittenWhileItHasFocusOrAfterARejectedEditUntilTheScheduleChanges()
    {
        using var overview = await OverviewAsync(Schedule.Custom(Schedule.ExampleCron));
        var entry = new Entry { Focused = true };
        var field = Field(overview, entry);
        field.StoredChanged();
        Assert.Equal(string.Empty, entry.Text);

        entry.Focused = false;
        field.StoredChanged();
        entry.Type(field, "bad");
        field.Commit();
        overview.Model.SetSchedule(Schedule.Custom("15 2 * * *"));
        field.StoredChanged();

        Assert.Equal("15 2 * * *", entry.Text);
        Assert.False(field.IsHoldingTypedText);
    }

    [Fact]
    public async Task TheScheduleKindSelectionIsReadBackAndANonSelectionIsIgnored()
    {
        using var overview = await OverviewAsync(Schedule.Daily(9, 30));
        var dropDown = new Selection();
        using var bindings = new Bindings();
        bindings.TwoWay(() => dropDown.Index, index => dropDown.Index = index, dropDown.OnEdited, overview, [nameof(OverviewViewModel.ScheduleIndex)], () => overview.ScheduleIndex, index => overview.ScheduleIndex = index, reapplyAlways: true);

        dropDown.Edit((int)ScheduleKind.Custom);
        Assert.Equal(ScheduleKind.Custom, overview.Model.Config.Schedule.Kind);
        Assert.Equal(Schedule.ExampleCron, overview.CronDraft);
        Assert.True(overview.ShowsCron);

        dropDown.Edit(Bindings.Index(Gtk.Constants.INVALID_LIST_POSITION));
        Assert.Equal((int)ScheduleKind.Custom, dropDown.Index);
        Assert.Equal(ScheduleKind.Custom, overview.Model.Config.Schedule.Kind);
    }

    [Fact]
    public async Task OneCompletionShowsOneToastEvenThoughTheShellAnnouncesItTwice()
    {
        var model = MockServices.Model(new StubPlatform(directory));
        models.Add(model);
        await model.StartAsync();
        using var shell = new ShellViewModel(model);
        var gate = new CompletionGate();
        var steps = new List<CompletionStep>();
        var opened = 0;
        shell.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName is nameof(ShellViewModel.IsCompletionOpen) && shell.IsCompletionOpen)
            {
                opened++;
            }

            if (args.PropertyName is nameof(ShellViewModel.IsCompletionOpen) or nameof(ShellViewModel.CompletionTitle) or nameof(ShellViewModel.CompletionMessage) or nameof(ShellViewModel.CompletionTint))
            {
                steps.Add(gate.Changed(shell.IsCompletionOpen, new Completion(shell.CompletionTitle, shell.CompletionMessage, shell.CompletionTint), windowVisible: true));
            }
        };

        model.Completion = new Completion(Text.StatusLastBackupFailed, Text.StatusCheckConnection, StatusTint.Critical);

        Assert.True(opened > 1);
        Assert.Equal(1, steps.Count(step => step == CompletionStep.Show));
        Assert.DoesNotContain(CompletionStep.Dismiss, steps);
    }

    private static CronField Field(OverviewViewModel overview, Entry entry) =>
        new(() => overview.CronDraft, text => overview.CronDraft = text, () => entry.Text, text => entry.Text = text, () => entry.Focused);

    private async Task<OverviewViewModel> OverviewAsync(Schedule schedule)
    {
        var model = MockServices.Model(new StubPlatform(directory));
        models.Add(model);
        await model.StartAsync();
        model.SetSchedule(schedule);
        return new OverviewViewModel(model, new NoDialogs());
    }

    private sealed class CountingSchedule
    {
        private readonly OverviewViewModel overview;

        public CountingSchedule(OverviewViewModel overview)
        {
            this.overview = overview;
            overview.Model.PropertyChanged += Changed;
        }

        public int Sets { get; private set; }

        public int ConfigChanges { get; private set; }

        public void Set(TimeSpan time)
        {
            Sets++;
            overview.ScheduleTime = time;
        }

        private void Changed(object? sender, PropertyChangedEventArgs args)
        {
            if (args.PropertyName == nameof(AppModel.Config))
            {
                ConfigChanges++;
            }
        }
    }

    private sealed class Entry
    {
        public string Text { get; set; } = string.Empty;

        public bool Focused { get; set; }

        public void Type(CronField field, string text)
        {
            Text = text;
            field.Edited();
        }
    }

    private sealed class Selection
    {
        private Action? edited;

        public int Index { get; set; }

        public void OnEdited(Action changed) => edited = changed;

        public void Edit(int index)
        {
            Index = index;
            edited?.Invoke();
        }
    }

    private sealed class NoDialogs : IDialogs
    {
        public Task<bool> ConfirmAsync(string title, string body, string confirm, string cancel, ConfirmKind kind = ConfirmKind.Normal) => Task.FromResult(false);

        public Task ShowWarningsAsync(BackupWarnings warnings) => Task.CompletedTask;

        public Task ShowCloudOnlyAsync(CloudOnlySkip skip) => Task.CompletedTask;

        public Task ShowExclusionsAsync() => Task.CompletedTask;

        public Task ShowChangeRecoveryKeyAsync() => Task.CompletedTask;

        public Task ShowLicencesAsync() => Task.CompletedTask;

        public Task ShowUnlinkAsync() => Task.CompletedTask;

        public Task ShowDeleteBackupAsync() => Task.CompletedTask;

        public Task ShowSpeedTestImageAsync(SpeedTestResult result) => Task.CompletedTask;

        public Task<IReadOnlyList<SnapshotEntry>?> BrowseSnapshotAsync(Snapshot snapshot) => Task.FromResult<IReadOnlyList<SnapshotEntry>?>(null);
    }
}
