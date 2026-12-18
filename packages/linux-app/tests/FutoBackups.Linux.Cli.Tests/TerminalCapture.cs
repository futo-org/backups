using System.Globalization;

using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Output;

namespace FutoBackups.Linux.Cli.Tests;

internal sealed class TerminalCapture : ITerminal, IDisposable
{
    public TextWriter Output { get; } = new StringWriter(CultureInfo.InvariantCulture);
    public TextWriter Error { get; } = new StringWriter(CultureInfo.InvariantCulture);

    public bool Interactive { get; set; }
    public Queue<string?> Lines { get; } = new();
    public Func<string?> Hidden { get; set; } = () => throw new InvalidOperationException();
    public string? Input { get; set; }

    public Task<string?> ReadAsync(InputKind kind) => Task.FromResult(kind switch
    {
        InputKind.Hidden => ReadHidden(),
        InputKind.StandardInput => ReadKeyInput(),
        _ => Lines.Dequeue(),
    });
    public string? ReadHidden() => Hidden();
    public string ReadKeyInput() => Input ?? throw new InvalidOperationException();

    public void Dispose()
    {
        Output.Dispose();
        Error.Dispose();
    }
}
