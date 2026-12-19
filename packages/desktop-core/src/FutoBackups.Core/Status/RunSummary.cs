using System.Globalization;

using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Core.Util;

namespace FutoBackups.Core.Status;

public static class RunSummary
{
    public static string Detail(RunRecord record)
    {
        var items = record.FilesProcessed is { } total ? Format.Count(total, Text.StatusOneItem, Text.StatusItems) : null;
        var processed = record.BytesProcessed is { } size ? Format.Bytes(size) : null;
        var files = record.FilesNew is { } count ? Format.Count(count, Text.StatusOneNewFile, Text.StatusNewFiles) : null;
        var added = record.DataAdded is { } bytes ? string.Format(CultureInfo.CurrentCulture, Text.StatusDataAdded, Format.Bytes(bytes)) : null;
        return string.Join(" · ", new[] { items, processed, files, added }.OfType<string>());
    }
}
