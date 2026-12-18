namespace FutoBackups.Linux.Cli.Output;

internal static class ExitCode
{
    public const int Done = 0;
    public const int Failed = 1;
    public const int Usage = 2;
    public const int NotSetUp = 3;
    public const int InputNeeded = 4;
    public const int Busy = 5;
    public const int Storage = 6;
    public const int NotFound = 7;
    public const int Warnings = 8;
    public const int Cancelled = 9;
    public const int Restart = 75;
}
