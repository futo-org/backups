using System.Globalization;

using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Pages.Settings;

public sealed partial class DiagnosticReportViewModel(
    Func<Task<string>> collect, IClipboard clipboard, IPickers pickers, TimeProvider time) : ObservableObject
{
    [ObservableProperty] public partial bool Busy { get; private set; }

    [ObservableProperty] public partial string? Error { get; private set; }

    public event Action<string>? Confirmed;

    [RelayCommand]
    private Task CopyAsync() => ExportAsync(async () =>
    {
        if (!clipboard.Copy(await collect())) throw new IOException();
        return Text.SettingsDiagnosticReportCopied;
    }, Text.SettingsDiagnosticReportCopyError);

    [RelayCommand]
    private Task SaveAsync() => ExportAsync(async () =>
    {
        var fileName = string.Create(CultureInfo.InvariantCulture, $"futo-backups-report-{time.GetLocalNow():yyyyMMdd-HHmm}.txt");
        var path = await pickers.PickSaveFileAsync(fileName, Text.SettingsDiagnosticReportFileType, ".txt");
        if (path is null) return null;
        var text = await collect();
        await Task.Run(() => new LinuxKeyFiles().WriteSecretAsync(path, text));
        return Text.SettingsDiagnosticReportSaved;
    }, Text.SettingsDiagnosticReportSaveError);

    private async Task ExportAsync(Func<Task<string?>> export, string failure)
    {
        if (Busy) return;
        Busy = true;
        Error = null;
        try
        {
            if (await export() is { } confirmation) Confirmed?.Invoke(confirmation);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            Error = failure;
        }
        finally
        {
            Busy = false;
        }
    }
}
