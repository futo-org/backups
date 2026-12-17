using FutoBackups.Core.Models;

namespace FutoBackups.Linux.Binding;

public enum CompletionStep
{
    None,
    Show,
    Hold,
    Dismiss,
}

public sealed class CompletionGate
{
    private Completion? shown;
    private bool held;

    public CompletionStep Changed(bool open, Completion completion, bool windowVisible)
    {
        if (!open)
        {
            held = false;
            var wasShown = shown is not null;
            shown = null;
            return wasShown ? CompletionStep.Dismiss : CompletionStep.None;
        }

        if (completion == shown) return CompletionStep.None;
        if (!windowVisible)
        {
            held = true;
            return CompletionStep.Hold;
        }

        held = false;
        shown = completion;
        return CompletionStep.Show;
    }

    public CompletionStep WindowShown(bool open, Completion completion)
    {
        if (!held) return CompletionStep.None;
        held = false;
        return Changed(open, completion, true);
    }

    public void Dismissed() => shown = null;
}
