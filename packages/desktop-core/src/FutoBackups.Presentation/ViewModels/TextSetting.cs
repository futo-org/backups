using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;

namespace FutoBackups.Presentation.ViewModels;

public sealed partial class TextSetting : ObservableObject
{
    private readonly Func<string> read;
    private readonly Func<string, Task<string?>> write;
    private string committed;
    private string draft;
    private int pendingApplies;
    private Task applying = Task.CompletedTask;

    public TextSetting(Func<string> read, Func<string, Task<string?>> write)
    {
        this.read = read;
        this.write = write;
        committed = read();
        draft = committed;
    }

    public string Draft
    {
        get => draft;
        set
        {
            if (!SetProperty(ref draft, value)) return;
            Error = null;
            IsSaved = false;
        }
    }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasError))]
    public partial string? Error { get; private set; }

    public bool HasError => Error is not null;

    [ObservableProperty]
    public partial bool IsSaved { get; private set; }

    public bool IsUnsaved() => pendingApplies > 0 || draft != committed || HasError;

    public void Refresh()
    {
        var current = read();
        if (pendingApplies == 0 && draft == committed && Error is null)
        {
            SetProperty(ref draft, current, nameof(Draft));
        }

        committed = current;
    }

    [RelayCommand(AllowConcurrentExecutions = true)]
    private async Task ApplyAsync()
    {
        pendingApplies++;
        var previous = applying;
        var done = new TaskCompletionSource();
        applying = done.Task;
        try
        {
            await previous;
            var submitted = draft;
            if (submitted == committed)
            {
                Error = null;
                return;
            }
            var error = await write(submitted);
            if (error is null)
            {
                committed = read();
            }

            if (draft != submitted) return;
            Error = error;
            if (error is not null) return;
            SetProperty(ref draft, committed, nameof(Draft));
            IsSaved = true;
        }
        finally
        {
            done.SetResult();
            pendingApplies--;
        }
    }
}
