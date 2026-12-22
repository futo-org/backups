using FutoBackups.Core.Onboarding;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Pages.Settings;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Tests;

public sealed class DiagnosticReportViewModelTests
{
    [Fact]
    public async Task CopyCollectsTheReportAndConfirmsItWasCopied()
    {
        var export = new ReportExports();
        var report = export.ViewModel();
        var confirmations = new List<string>();
        report.Confirmed += confirmations.Add;

        await report.CopyCommand.ExecuteAsync(null);

        Assert.Equal(ReportExports.Report, export.Copied);
        Assert.Equal(1, export.Collected);
        Assert.Equal([Text.SettingsDiagnosticReportCopied], confirmations);
        Assert.Null(report.Error);
        Assert.False(report.Busy);
    }

    [Fact]
    public async Task SaveUsesTheChosenFileAndSuggestsATimestampedTextFile()
    {
        var directory = Directory.CreateTempSubdirectory("futo-diagnostic-report-");
        try
        {
            var export = new ReportExports { SelectedFile = Path.Combine(directory.FullName, "my report.txt") };
            var report = export.ViewModel();
            var confirmations = new List<string>();
            report.Confirmed += confirmations.Add;

            await report.SaveCommand.ExecuteAsync(null);

            Assert.Equal(("futo-backups-report-20261218-1234.txt", Text.SettingsDiagnosticReportFileType, ".txt"), export.Suggestion);
            Assert.Equal(ReportExports.Report, await File.ReadAllTextAsync(export.SelectedFile, TestContext.Current.CancellationToken));
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(export.SelectedFile));
            Assert.Equal([Text.SettingsDiagnosticReportSaved], confirmations);
            Assert.Null(report.Error);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task DismissingSaveDoesNotCollectTheReportOrConfirmAnExport()
    {
        var export = new ReportExports();
        var report = export.ViewModel();
        var confirmations = new List<string>();
        report.Confirmed += confirmations.Add;

        await report.SaveCommand.ExecuteAsync(null);

        Assert.Equal(0, export.Collected);
        Assert.Empty(confirmations);
        Assert.Null(report.Error);
    }

    [Fact]
    public async Task SaveShowsAnErrorWhenTheChosenFileCannotBeWritten()
    {
        var directory = Directory.CreateTempSubdirectory("futo-diagnostic-report-");
        try
        {
            var export = new ReportExports { SelectedFile = Path.Combine(directory.FullName, "missing", "report.txt") };
            var report = export.ViewModel();
            var confirmations = new List<string>();
            report.Confirmed += confirmations.Add;

            await report.SaveCommand.ExecuteAsync(null);

            Assert.Equal(Text.SettingsDiagnosticReportSaveError, report.Error);
            Assert.Empty(confirmations);
            Assert.False(report.Busy);
        }
        finally
        {
            directory.Delete(recursive: true);
        }
    }

    [Fact]
    public async Task CopyShowsAnErrorWhenTheClipboardRefusesIt()
    {
        var export = new ReportExports { AllowsCopy = false };
        var report = export.ViewModel();

        await report.CopyCommand.ExecuteAsync(null);

        Assert.Equal(Text.SettingsDiagnosticReportCopyError, report.Error);
        Assert.False(report.Busy);
    }
}

internal sealed class ReportExports : IClipboard, IPickers
{
    internal const string Report = "[System]\n[Helper log]\n";

    public string? SelectedFile { get; init; }
    public bool AllowsCopy { get; init; } = true;
    public int Collected { get; private set; }
    public string? Copied { get; private set; }
    public (string Name, string Type, string Extension) Suggestion { get; private set; }

    public DiagnosticReportViewModel ViewModel() => new(() =>
    {
        Collected++;
        return Task.FromResult(Report);
    }, this, this, new FixedTime());

    public Task<bool> CopyImageAsync(byte[] png) => throw new NotSupportedException();

    public bool Copy(string text)
    {
        if (!AllowsCopy) return false;
        Copied = text;
        return true;
    }

    public bool CopySecret(string text) => throw new NotSupportedException();

    public Task<string?> PickSaveFileAsync(string suggestedName, string typeName, string extension)
    {
        Suggestion = (suggestedName, typeName, extension);
        return Task.FromResult(SelectedFile);
    }

    public Task<string?> PickFolderAsync(string? commitText = null, StandardFolder? startIn = null) => throw new NotSupportedException();

    public Task<IReadOnlyList<string>> PickFoldersAsync(string? commitText = null, StandardFolder? startIn = null) => throw new NotSupportedException();

    public Task<string?> PickFileAsync() => throw new NotSupportedException();

    private sealed class FixedTime : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(2026, 12, 18, 12, 34, 0, TimeSpan.Zero);

        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;
    }
}
