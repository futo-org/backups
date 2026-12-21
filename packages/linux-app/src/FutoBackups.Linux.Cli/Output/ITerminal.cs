using System.Text;

using FutoBackups.Core.State;
using FutoBackups.Linux.Cli.Ipc;
using FutoBackups.Linux.Cli.Service;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Output;

internal interface ITerminal
{
    TextWriter Output { get; }
    TextWriter Error { get; }
    bool Interactive { get; }
    Task<string?> ReadAsync(InputKind kind);
}

internal sealed class ConsoleTerminal(CancellationToken cancellation) : ITerminal, IDashboardScreen
{
    public TextWriter Output => Console.Out;
    public TextWriter Error => Console.Error;
    public bool Interactive => !Console.IsInputRedirected && !Console.IsErrorRedirected;
    public bool Available => Interactive && !Console.IsOutputRedirected && Dashboard.Supports(Environment.GetEnvironmentVariable(Verbs.TerminalType));
    public void UsePlainOutput() => Environment.SetEnvironmentVariable(Verbs.TerminalType, Verbs.Dumb);
    public XenoAtom.Terminal.TerminalSession Open() => XenoAtom.Terminal.Terminal.Open(options: new() { EnableOsc52Clipboard = false });
    public Task<string?> ReadAsync(InputKind kind) => Task.Run(() => kind switch
    {
        InputKind.Hidden => HiddenLine(),
        InputKind.StandardInput => Console.IsInputRedirected ? KeyInput.Read(Console.In) : HiddenLine(),
        _ => Console.ReadLine(),
    }, cancellation).WaitAsync(cancellation);

    private string? HiddenLine()
    {
        var line = KeyInput.ReadHidden(() => Console.ReadKey(intercept: true), cancellation);
        Error.WriteLine();
        return line;
    }
}

internal static class KeyInput
{
    public const int Limit = 4096;

    public static string? ReadHidden(Func<ConsoleKeyInfo> read, CancellationToken cancellation)
    {
        const int digitsPerLine = 16;
        var input = new StringBuilder();
        var lineStart = 0;
        var lines = 0;
        var afterCarriageReturn = false;
        while (true)
        {
            cancellation.ThrowIfCancellationRequested();
            var key = read();
            if (key.KeyChar == '\u0004') return null;
            var lineFeed = afterCarriageReturn && key.KeyChar == '\n';
            afterCarriageReturn = false;
            if (lineFeed) continue;
            if (key.Key == ConsoleKey.Enter || key.KeyChar is '\n' or '\r')
            {
                if (input.Length > Limit) return string.Empty;
                var line = input.ToString(lineStart, input.Length - lineStart);
                if (++lines == RepositoryKeys.MasterKeyLength / digitsPerLine || RepositoryKeys.HexDigitCount(line) != digitsPerLine ||
                    !line.All(c => char.IsAsciiHexDigit(c) || c is ' ' or '-')) return input.ToString();
                lineStart = input.Length;
                afterCarriageReturn = key.KeyChar == '\r';
                continue;
            }

            if (input.Length > Limit) continue;
            if (key.Key == ConsoleKey.Backspace)
            {
                if (input.Length > lineStart) input.Length--;
            }
            else if (!char.IsControl(key.KeyChar))
            {
                input.Append(key.KeyChar);
            }
        }
    }

    public static string Read(TextReader input)
    {
        var buffer = new char[Limit + 1];
        var length = input.ReadBlock(buffer, 0, buffer.Length);
        return length > Limit ? string.Empty : new string(buffer, 0, length);
    }
}
