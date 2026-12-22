using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public sealed class SpeedTestRows
{
    public const string ActionButton = "settings-speed-test";
    public const string ProgressRow = "settings-speed-test-progress";
    public const string ResultRow = "settings-speed-test-result";
    public const string ShareButton = "settings-speed-test-share";

    private const int CellSpacing = 6;
    private const int ColumnSpacing = 18;

    private readonly SpeedTestViewModel speed;
    private readonly Bindings bindings;

    private SpeedTestRows(SpeedTestViewModel speed, Bindings bindings)
    {
        this.speed = speed;
        this.bindings = bindings;
    }

    public static void Add(Adw.PreferencesGroup group, SettingsContext context)
    {
        var rows = new SpeedTestRows(context.SpeedTest, context.Bindings);
        foreach (var row in new[] { rows.Action(), rows.Refusal(), rows.Error(), rows.Progress(), rows.Result() })
        {
            group.Add(row);
        }
    }

    private Adw.ActionRow Action()
    {
        var row = Rows.Action(Text.SpeedTestTitle, Text.SpeedTestHint);
        var action = SettingsContext.Button(Text.SpeedTestStart);
        action.SetName(ActionButton);
        A11y.Description(action, Text.SpeedTestHint);
        bindings.On(speed, nameof(SpeedTestViewModel.ActionLabel), () => action.SetLabel(speed.ActionLabel));
        bindings.Command(action, speed.StartOrCancelCommand);
        row.AddSuffix(action);
        bindings.Visible(row, speed, nameof(SpeedTestViewModel.IsOffered), () => speed.IsOffered);
        return row;
    }

    private Adw.PreferencesRow Refusal()
    {
        var refusal = Rows.Notice();
        bindings.On(speed, nameof(SpeedTestViewModel.Refusal), () => refusal.Set(speed.Refusal));
        return refusal.Row;
    }

    private Adw.PreferencesRow Error()
    {
        var error = Rows.Error();
        bindings.On(speed, nameof(SpeedTestViewModel.Error), () => error.Set(speed.Error));
        return error.Row;
    }

    private Adw.PreferencesRow Progress()
    {
        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        bindings.Visible(spinner, speed, nameof(SpeedTestViewModel.IsPending), () => speed.IsPending);
        var status = Label("heading");
        status.SetHexpand(true);
        bindings.On(speed, nameof(SpeedTestViewModel.Status), () =>
        {
            status.SetText(speed.Status);
            A11y.Announce(status, speed.Status, Gtk.AccessibleAnnouncementPriority.Medium);
        });
        var detail = Label("dim-label", "numeric");
        bindings.Text(detail, speed, nameof(SpeedTestViewModel.Detail), () => speed.Detail);
        bindings.Visible(detail, speed, nameof(SpeedTestViewModel.HasDetail), () => speed.HasDetail);
        var bar = Gtk.ProgressBar.New();
        bindings.On(speed, [nameof(SpeedTestViewModel.Progress), nameof(SpeedTestViewModel.Status)], () =>
        {
            bar.SetFraction(speed.Progress);
            A11y.Label(bar, speed.Status);
        });
        bindings.Visible(bar, speed, nameof(SpeedTestViewModel.IsMeasuring), () => speed.IsMeasuring);

        var heading = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        heading.Append(status);
        heading.Append(spinner);
        var row = Row(ProgressRow, heading, detail, bar);
        bindings.Visible(row, speed, nameof(SpeedTestViewModel.IsActive), () => speed.IsActive);
        return row;
    }

    private Adw.PreferencesRow Result()
    {
        var fastest = Gtk.Box.New(Gtk.Orientation.Horizontal, 36);
        fastest.Append(Fastest(Text.SpeedTestUpload, nameof(SpeedTestViewModel.UploadSpeed), () => speed.UploadSpeed));
        fastest.Append(Fastest(Text.SpeedTestDownload, nameof(SpeedTestViewModel.DownloadSpeed), () => speed.DownloadSpeed));

        var latency = Label("dim-label", "numeric");
        bindings.Text(latency, speed, nameof(SpeedTestViewModel.Latency), () => speed.Latency);
        bindings.Visible(latency, speed, nameof(SpeedTestViewModel.HasLatency), () => speed.HasLatency);
        var loadedLatency = Label("dim-label", "numeric");
        bindings.Text(loadedLatency, speed, nameof(SpeedTestViewModel.LoadedLatency), () => speed.LoadedLatency);
        bindings.Visible(loadedLatency, speed, nameof(SpeedTestViewModel.HasLoadedLatency), () => speed.HasLoadedLatency);

        var table = Gtk.Grid.New();
        table.SetRowSpacing(CellSpacing);
        table.SetColumnSpacing(ColumnSpacing);
        bindings.On(speed, nameof(SpeedTestViewModel.Rows), () => Fill(table));

        var backups = Label("dim-label", "caption");
        backups.SetText(Text.SpeedTestRealBackups);
        var automatic = Label("dim-label", "caption");
        automatic.SetText(Text.SpeedTestAutomaticNote);
        bindings.Visible(automatic, speed, nameof(SpeedTestViewModel.IsAutomaticResult), () => speed.IsAutomaticResult);

        var tested = Label("dim-label", "caption");
        tested.SetHexpand(true);
        bindings.Text(tested, speed, nameof(SpeedTestViewModel.TestedText), () => speed.TestedText);
        var share = SettingsContext.Button(Text.SpeedTestShare);
        share.SetName(ShareButton);
        bindings.Command(share, speed.ShareCommand);
        bindings.Visible(share, speed, nameof(SpeedTestViewModel.CanShare), () => speed.CanShare);
        var footer = Gtk.Box.New(Gtk.Orientation.Horizontal, 12);
        footer.Append(tested);
        footer.Append(share);
        bindings.Visible(footer, speed, nameof(SpeedTestViewModel.HasTestedText), () => speed.HasTestedText);

        var row = Row(ResultRow, fastest, latency, loadedLatency, table, backups, automatic, footer);
        bindings.Visible(row, speed, nameof(SpeedTestViewModel.HasResult), () => speed.HasResult);
        bindings.On(speed, nameof(SpeedTestViewModel.Announcement), () =>
        {
            if (speed.Announcement.Length > 0) A11y.Announce(row, speed.Announcement, Gtk.AccessibleAnnouncementPriority.Medium);
        });
        return row;
    }

    private Gtk.Box Fastest(string direction, string property, Func<string> get)
    {
        var caption = Label("dim-label", "caption");
        caption.SetText(direction);
        var value = Label("title-2", "numeric");
        bindings.Text(value, speed, property, get);
        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 2);
        box.Append(caption);
        box.Append(value);
        return box;
    }

    private void Fill(Gtk.Grid table)
    {
        while (table.GetFirstChild() is { } child)
        {
            table.Remove(child);
        }

        string[] headings = [Text.SpeedTestConnections, Text.SpeedTestUpload, Text.SpeedTestDownload];
        for (var column = 0; column < headings.Length; column++)
        {
            table.Attach(Cell(headings[column], column, "dim-label", "caption"), column, 0, 1, 1);
        }

        for (var index = 0; index < speed.Rows.Count; index++)
        {
            var row = speed.Rows[index];
            table.Attach(Connections(row), 0, index + 1, 1, 1);
            table.Attach(Cell(row.Upload, 1, Weight(row)), 1, index + 1, 1, 1);
            table.Attach(Cell(row.Download, 2, Weight(row)), 2, index + 1, 1, 1);
        }
    }

    private static Gtk.Widget Connections(SpeedTestRow row)
    {
        var count = Cell(row.ConnectionsText, 0, Weight(row));
        if (!row.IsYourSetting) return count;
        var yours = Label("accent", "caption");
        yours.SetText(Text.SpeedTestYourSetting);
        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 8);
        box.Append(count);
        box.Append(yours);
        return box;
    }

    private static string[] Weight(SpeedTestRow row) => row.IsYourSetting ? ["numeric", "heading"] : ["numeric"];

    private static Gtk.Label Cell(string text, int column, params string[] cssClasses)
    {
        var cell = Label(cssClasses);
        cell.SetText(text);
        if (column > 0)
        {
            cell.SetHexpand(true);
            cell.SetXalign(1);
        }

        return cell;
    }

    private static Gtk.Label Label(params string[] cssClasses) => DialogLayout.Paragraph(null, cssClasses);

    private static Adw.PreferencesRow Row(string name, params Gtk.Widget[] children)
    {
        var box = Gtk.Box.New(Gtk.Orientation.Vertical, 12);
        box.SetMarginTop(12);
        box.SetMarginBottom(12);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        foreach (var child in children)
        {
            box.Append(child);
        }

        var row = Adw.PreferencesRow.New();
        row.SetName(name);
        row.SetActivatable(false);
        row.SetFocusable(false);
        row.SetChild(box);
        return row;
    }
}
