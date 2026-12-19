using FutoBackups.Core.Models;

namespace FutoBackups.Presentation.ViewModels;

internal sealed class RecoveryKeyReveal
{
    private int generation;
    private bool checkingOwner;

    public void Hide(Action<string?> show, bool deactivating = false)
    {
        if (!deactivating || !checkingOwner)
        {
            generation++;
            checkingOwner = false;
        }

        show(null);
    }

    public async Task ReadAsync(AppModel model, Action<string?> show)
    {
        var request = ++generation;
        checkingOwner = true;
        try
        {
            bool BeginRead()
            {
                if (request != generation) return false;
                checkingOwner = false;
                return true;
            }

            void Reveal(string key)
            {
                if (request == generation) show(key);
            }

            if (await model.RevealRecoveryKeyAsync(BeginRead, Reveal) is null && request == generation) show(null);
        }
        finally
        {
            if (request == generation) checkingOwner = false;
        }
    }
}
