using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Dialogs;

namespace FutoBackups.Linux.Platform;

internal static class DeviceDashboard
{
    internal static Uri? ParseLink(string output)
    {
        if (!Uri.TryCreate(output.Trim(), UriKind.Absolute, out var link)
            || link.Scheme != Uri.UriSchemeHttp || link.Host != "127.0.0.1" || link.Port <= 0
            || link.UserInfo.Length != 0 || link.PathAndQuery != "/" || link.Fragment.Length != 65
            || !link.Fragment.AsSpan(1).ContainsOnlyHexDigits())
        {
            return null;
        }

        return link;
    }

    private static bool ContainsOnlyHexDigits(this ReadOnlySpan<char> value)
    {
        foreach (var digit in value)
        {
            if (!char.IsAsciiHexDigitLower(digit)) return false;
        }

        return true;
    }

    public static async Task OpenAsync(AppServices services)
    {
        var start = new ProcessStartInfo("/usr/bin/futo-backups-devices")
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            ArgumentList = { "open" },
        };
        var connections = services.Model.Config.UploadConnections ?? services.Model.AutomaticConnections;
        if (connections is > 0) start.ArgumentList.Add(connections.Value.ToString(CultureInfo.InvariantCulture));
        try
        {
            using var process = Process.Start(start);
            if (process is not null)
            {
                var output = await process.StandardOutput.ReadToEndAsync();
                await process.WaitForExitAsync();
                if (process.ExitCode == 0 && ParseLink(output) is { } link && await services.Browser.LaunchAsync(link))
                {
                    return;
                }
            }
        }
        catch (Exception error) when (error is Win32Exception or IOException or InvalidOperationException)
        {
            Log.Warn("Could not launch the device backup dashboard");
        }

        await Alerts.NoticeAsync(services.Dialogs, Text.AppleDevicesTitle, Text.AppleDevicesUnavailable, Text.CommonClose);
    }
}
