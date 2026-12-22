using FutoBackups.Core.SpeedTests;
using FutoBackups.Core.Strings;

namespace FutoBackups.Linux.Cli.Output;

internal sealed class SpeedTestDisplay(ITerminal terminal, bool json)
{
    private const char ToLineStart = '\r';

    private string phase = string.Empty;
    private int? position;
    private int liveLength;

    public void Introduce()
    {
        if (!json) terminal.Error.WriteLine(Text.SpeedTestHint);
    }

    public void Show(SpeedTestEvent happened)
    {
        try
        {
            if (json) terminal.Output.WriteLine(happened.Line);
            else Describe(happened);
        }
        catch (IOException)
        {
        }
    }

    public void Clear()
    {
        if (liveLength == 0) return;
        Replace(string.Empty);
        terminal.Error.Write(ToLineStart);
    }

    private void Describe(SpeedTestEvent happened)
    {
        switch (happened)
        {
            case SpeedTestEvent.Waiting waiting:
                Begin(SpeedTestText.Waiting(waiting.Direction));
                DescribeQueue(waiting);
                break;
            case SpeedTestEvent.Running running:
                Begin(SpeedTestText.Testing(running.Direction));
                if (terminal.Interactive) Replace(SpeedTestText.Live(running.BitsPerSecond, running.Connections));
                break;
            case SpeedTestEvent.Measured measured when !terminal.Interactive:
                terminal.Error.WriteLine(SpeedTestText.Measured(measured.Stage, measured.MaxBitsPerSecond));
                break;
        }
    }

    private void Begin(string next)
    {
        if (next == phase) return;
        Clear();
        phase = next;
        position = null;
        terminal.Error.WriteLine(next);
    }

    private void DescribeQueue(SpeedTestEvent.Waiting waiting)
    {
        var queue = SpeedTestText.Queue(waiting.Position, waiting.EstimatedWaitSeconds);
        if (terminal.Interactive) Replace(queue);
        else if (waiting.Position != position) terminal.Error.WriteLine(queue);
        position = waiting.Position;
    }

    private void Replace(string text)
    {
        terminal.Error.Write(ToLineStart + text.PadRight(liveLength));
        terminal.Error.Flush();
        liveLength = text.Length;
    }
}
