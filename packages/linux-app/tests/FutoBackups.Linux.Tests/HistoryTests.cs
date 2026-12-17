using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Dialogs;
using FutoBackups.Linux.Pages;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Tests;

public sealed class HistoryTests
{
    [Fact]
    public void TheTopOfTheBrowserIsOneCurrentSegmentWithoutASeparator()
    {
        var segment = Assert.Single(PathBar.Segments([new Crumb(Text.RestoreBackedUpFolders, 0, _ => { })]));

        Assert.Equal(Text.RestoreBackedUpFolders, segment.Title);
        Assert.False(segment.HasSeparator);
        Assert.True(segment.IsCurrent);
    }

    [Fact]
    public void EveryFolderBelowTheTopHasASeparatorAndOnlyTheLastIsCurrent()
    {
        var opened = new List<int>();
        var segments = PathBar.Segments([new Crumb(Text.RestoreBackedUpFolders, 0, opened.Add), new Crumb("Documents", 1, opened.Add), new Crumb("Taxes", 2, opened.Add)]);

        Assert.Equal([Text.RestoreBackedUpFolders, "Documents", "Taxes"], segments.Select(segment => segment.Title));
        Assert.Equal([false, true, true], segments.Select(segment => segment.HasSeparator));
        Assert.Equal([false, false, true], segments.Select(segment => segment.IsCurrent));

        segments[1].Crumb.OpenCommand.Execute(null);
        segments[0].Crumb.OpenCommand.Execute(null);
        Assert.Equal([1, 0], opened);
    }

    [Theory]
    [InlineData(StatusTint.Success, "object-select-symbolic", "success")]
    [InlineData(StatusTint.Caution, "dialog-warning-symbolic", "warning")]
    [InlineData(StatusTint.Critical, "dialog-error-symbolic", "error")]
    [InlineData(StatusTint.Neutral, "dialog-information-symbolic", "dim-label")]
    [InlineData(StatusTint.Accent, "dialog-information-symbolic", "dim-label")]
    public void ARestoreResultShowsTheIconAndColourOfItsOutcome(StatusTint tint, string icon, string cssClass)
    {
        var (names, shown) = RestoreResult.Prefix(tint);

        Assert.Equal([icon], names);
        Assert.Equal(cssClass, shown);
    }

    [Theory]
    [InlineData(true, true, true, RestoreToast.None)]
    [InlineData(false, true, true, RestoreToast.Now)]
    [InlineData(true, true, false, RestoreToast.UnlessTheWindowComesBack)]
    [InlineData(false, true, false, RestoreToast.Now)]
    [InlineData(false, false, false, RestoreToast.None)]
    [InlineData(true, false, false, RestoreToast.None)]
    public void AFinishedRestoreToastsOnlyWhenItsRowIsNotInFrontOfTheUser(bool pageVisible, bool windowVisible, bool windowActive, RestoreToast toast) =>
        Assert.Equal(toast, RestoreResult.Toast(pageVisible, windowVisible, windowActive));

    [Fact]
    public void TheToastOffersTheFileManagerOnlyWhenSomethingWasRestored()
    {
        Assert.Equal(Text.CommonShowInFileExplorer, RestoreResult.ToastButton(true));
        Assert.Null(RestoreResult.ToastButton(false));
    }

    [Theory]
    [InlineData(false, 1, BrowserClick.Toggle)]
    [InlineData(false, 2, BrowserClick.Swallow)]
    [InlineData(true, 1, BrowserClick.None)]
    [InlineData(true, 2, BrowserClick.Open)]
    [InlineData(false, 3, BrowserClick.None)]
    public void AClickTogglesAFileAndADoubleClickOpensAFolder(bool isDirectory, int presses, BrowserClick click) =>
        Assert.Equal(click, SnapshotBrowserDialog.Click(isDirectory, presses));

    [Theory]
    [InlineData(true, true, false, true, true)]
    [InlineData(true, false, false, false, true)]
    [InlineData(true, true, true, false, false)]
    [InlineData(false, true, false, false, false)]
    public void RefreshAndFindWorkOnlyOnHistoryAndNeverUnderADialog(bool showsHistory, bool canRefresh, bool dialogOpen, bool refresh, bool find) =>
        Assert.Equal((refresh, find), Actions.HistoryEnabled(showsHistory, canRefresh, dialogOpen));

    [Fact]
    public void ASnapshotSummaryWrapsOnlyBetweenItsParts() =>
        Assert.Equal("182,340\u00A0files · 48.2\u00A0GB", SnapshotRow.KeptTogether("182,340 files · 48.2 GB"));

    [Theory]
    [InlineData(StatusIcon.Check, "success")]
    [InlineData(StatusIcon.Warning, "warning")]
    [InlineData(StatusIcon.Cross, "error")]
    [InlineData(StatusIcon.Download, "accent")]
    [InlineData(StatusIcon.Upload, "accent")]
    [InlineData(StatusIcon.Pause, "dim-label")]
    public void ActivityIconsAreColouredByOutcome(StatusIcon icon, string cssClass) =>
        Assert.Equal(cssClass, RunRow.Tint(icon));

    [Fact]
    public void ReplacingAFocusedActivityRowFocusesTheNewDetailAtThatIndex()
    {
        Assert.SkipUnless(Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") is not null || Environment.GetEnvironmentVariable("DISPLAY") is not null, "needs a GTK display");
        Gtk.Module.Initialize();
        Assert.SkipUnless(Gtk.Functions.InitCheck(), "could not open the GTK display");

        var window = Gtk.Window.New();
        try
        {
            var list = Gtk.ListBox.New();
            list.SetSelectionMode(Gtk.SelectionMode.None);
            window.SetChild(list);
            window.Present();
            var rows = new Reconciler<string, string, Gtk.ListBoxRow>(new ListBoxRows(list, () => null), item => item, detail =>
            {
                var label = Gtk.Label.New(detail);
                label.SetSelectable(true);
                var row = Gtk.ListBoxRow.New();
                row.SetActivatable(false);
                row.SetFocusable(false);
                row.SetChild(label);
                return row;
            }, (_, _) => { });

            rows.Reconcile(["Earlier activity", "Backing up… 25%", "Later activity"]);
            var oldDetail = rows.RowFor("Backing up… 25%")!.GetChild()!;
            Assert.True(oldDetail.GrabFocus());
            Assert.Same(oldDetail, window.GetFocus());

            rows.Reconcile(["Earlier activity", "Backing up… 50%", "Later activity"]);

            Assert.Same(rows.RowFor("Backing up… 50%")!.GetChild(), window.GetFocus());
        }
        finally
        {
            window.Destroy();
        }
    }

    [Fact]
    public void ARunLoggedOnlyOnThisComputerOffersItsLogButClaimsNoSupportCode()
    {
        var log = Path.GetTempFileName();
        try
        {
            var local = new RunItem(Text.RunBackupComplete, "Today at 14:30", StatusIcon.Check, false, log, null);
            var shared = local with { SupportCode = "7f3c2a9e" };
            var gone = shared with { SupportLog = log + ".gone" };

            Assert.True(local.HasSupportLog);
            Assert.Null(RunRow.SupportCode(local));
            Assert.Equal("Support code: 7f3c2a9e", RunRow.SupportCode(shared));
            Assert.Null(RunRow.SupportCode(gone));
        }
        finally
        {
            File.Delete(log);
        }
    }
}
