using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Platform.Helper;

namespace FutoBackups.Linux.Cli.Output;

internal static class DiagnosticText
{
    public static string Helper(HelperStatus helper) => helper.Status switch
    {
        HelperState.Missing => Text.CliHelperMissing,
        HelperState.Ready => string.Format(CultureInfo.CurrentCulture, Text.CliHelperReady, helper.Version, helper.Protocol),
        HelperState.TooOld when helper.Protocol is null => string.Format(CultureInfo.CurrentCulture, Text.CliHelperLegacy, helper.Version, HelperDiskSnapshots.MinimumProtocol),
        HelperState.TooOld => string.Format(CultureInfo.CurrentCulture, Text.CliHelperTooOld, helper.Version, helper.Protocol, HelperDiskSnapshots.MinimumProtocol),
        _ => Text.CliHelperUnknown,
    };

    public static string Service(ServiceState service) => string.Format(CultureInfo.CurrentCulture, service switch
    {
        ServiceState.Active => Text.CliServiceActive,
        ServiceState.Inactive => Text.CliServiceInactive,
        _ => Text.CliServiceUnknown,
    }, CliConstants.ServiceUnit);
}
