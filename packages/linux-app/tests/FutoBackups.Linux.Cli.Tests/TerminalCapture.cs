using System.Globalization;

using FutoBackups.Linux.Cli.Output;

namespace FutoBackups.Linux.Cli.Tests;

internal sealed class TerminalCapture : ITerminal, IDisposable
{
    public TextWriter Output { get; } = new StringWriter(CultureInfo.InvariantCulture);
    public TextWriter Error { get; } = new StringWriter(CultureInfo.InvariantCulture);

    public void Dispose()
    {
        Output.Dispose();
        Error.Dispose();
    }
}
