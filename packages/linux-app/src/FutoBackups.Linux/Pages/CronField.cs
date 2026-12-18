namespace FutoBackups.Linux.Pages;

public sealed class CronField(Func<string> stored, Action<string> commit, Func<string> typed, Action<string> show, Func<bool> focused)
{
    private string? heldFor;
    private bool dirty;
    private bool showing;

    public bool IsHoldingTypedText => heldFor is not null;

    public void StoredChanged() => Apply(focused());

    public void Edited()
    {
        if (!showing)
        {
            dirty = true;
        }
    }

    public bool Commit()
    {
        if (!dirty) return false;
        dirty = false;
        var text = typed();
        var before = stored();
        commit(text);
        heldFor = stored() == before && text.Trim() != before ? before : null;
        return true;
    }

    public void Left()
    {
        Commit();
        Apply(false);
    }

    private void Apply(bool hasFocus)
    {
        var value = stored();
        if (heldFor is { } held)
        {
            if (held == value) return;
            heldFor = null;
        }

        if (dirty || hasFocus || typed() == value) return;
        showing = true;
        try
        {
            show(value);
        }
        finally
        {
            showing = false;
        }
    }
}
