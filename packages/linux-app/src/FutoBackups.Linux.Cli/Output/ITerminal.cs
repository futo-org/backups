namespace FutoBackups.Linux.Cli.Output;

internal interface ITerminal
{
    TextWriter Output { get; }
    TextWriter Error { get; }
}

internal sealed class ConsoleTerminal : ITerminal
{
    public TextWriter Output => Console.Out;
    public TextWriter Error => Console.Error;
}
