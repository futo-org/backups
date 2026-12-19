using System.Globalization;
using System.Text;

using FutoBackups.Linux.Platform;

namespace FutoBackups.Linux.Tests;

public sealed class CrashReportTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-crash-report-").FullName;

    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public void AppendsTimestampedErrorsToALogInAnOwnerOnlyFolder()
    {
        var state = Path.Combine(directory, "state");
        var log = Path.Combine(state, "crash.log");
        var first = new InvalidOperationException("first failure");
        var second = new IOException("échec");

        CrashReport.Write(log, first);
        CrashReport.Write(log, second);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(state));
        var entries = Encoding.UTF8.GetString(File.ReadAllBytes(log)).Split("\n\n", StringSplitOptions.None);
        Assert.Collection(entries, entry => AssertEntry(entry, first), entry => AssertEntry(entry, second), entry => Assert.Empty(entry));
    }

    private static void AssertEntry(string entry, Exception error)
    {
        var separator = entry.IndexOf(' ');
        Assert.True(separator > 0);
        Assert.True(DateTimeOffset.TryParseExact(entry[..separator], "O", CultureInfo.InvariantCulture, DateTimeStyles.None, out _));
        Assert.Equal(error.ToString(), entry[(separator + 1)..]);
    }
}
