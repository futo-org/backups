using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Ipc;

internal delegate Task<int> HandleCommand(CommandLine command, CommandTerminal terminal);

internal enum InputKind { Line, Hidden, StandardInput }

internal sealed class CommandTerminal(TextWriter output, TextWriter error, bool interactive, bool standardInput,
    Func<InputKind, Task<string?>> read, CancellationToken disconnected) : ITerminal
{
    public TextWriter Output { get; } = output;
    public TextWriter Error { get; } = error;
    public bool Interactive { get; } = interactive;
    public bool StandardInput { get; } = standardInput;
    public AccountResult? Setup { get; set; }
    public CancellationToken Disconnected { get; } = disconnected;

    Task<string?> ITerminal.ReadAsync(InputKind kind) => ReadAsync(kind);

    public Task<string?> ReadAsync(InputKind kind, string? prompt = null)
    {
        Disconnected.ThrowIfCancellationRequested();
        if (kind == InputKind.StandardInput ? !StandardInput || prompt is not null : !Interactive) throw new InvalidOperationException();
        if (prompt is not null)
        {
            Error.Write(prompt);
            Error.Flush();
        }

        return read(kind).WaitAsync(Disconnected);
    }

    public static CommandTerminal OutputOnly(ITerminal terminal, CancellationToken cancellation) =>
        new(terminal.Output, terminal.Error, false, false, _ => throw new InvalidOperationException(), cancellation);
}
