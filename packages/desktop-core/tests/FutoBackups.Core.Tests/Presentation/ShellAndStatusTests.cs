using FutoBackups.Core.Models;
using FutoBackups.Core.Status;
using FutoBackups.Core.Tests.Models;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Core.Tests.Presentation;

public class ShellAndStatusTests
{
    private sealed class Probe(AppModel model) : ModelViewModel(model)
    {
        public string Host => Model.Config.Host;

        public IReadOnlyList<string> Folders => Model.Config.Folders.ToList();
    }

    [Fact]
    public async Task ADerivedPropertyIsAnnouncedOnlyWhenItsValueChanges()
    {
        var model = await new AppWorld().SignedInAsync();
        using var probe = new Probe(model);
        model.UpdateConfig(config => config with { Host = "first-pc" });
        var changed = new List<string?>();
        probe.PropertyChanged += (_, args) => changed.Add(args.PropertyName);

        model.UpdateConfig(config => config with { Host = "study-pc" });
        model.UpdateConfig(config => config with { Folders = config.Folders.ToList() });

        Assert.Equal([nameof(Probe.Host)], changed);
    }

    [Theory]
    [InlineData(StatusTint.Critical)]
    [InlineData(StatusTint.Success)]
    public async Task ACompletionOpensWithItsTintAndIsConsumed(StatusTint tint)
    {
        var model = await new AppWorld().SignedInAsync();
        using var shell = new ShellViewModel(model);

        model.Completion = new Completion("Backup finished", "All done", tint);

        Assert.True(shell.IsCompletionOpen);
        Assert.Equal(("Backup finished", "All done", tint), (shell.CompletionTitle, shell.CompletionMessage, shell.CompletionTint));
        Assert.Null(model.Completion);
    }

    [Fact]
    public async Task TheStatusShowsTheModelsIconAndTint()
    {
        var model = await new AppWorld().SignedInAsync();
        using var status = new StatusViewModel(model, new FakeDialogs(), new FakeShell());

        Assert.Equal(model.Status.Icon, status.Icon);
        Assert.Equal(model.Status.Tint, status.Tint);
    }

    [Fact]
    public async Task AddingFoldersFromTheStatusOpensTheFoldersPage()
    {
        var shell = new FakeShell();
        using var status = new StatusViewModel(await new AppWorld().SignedInAsync(), new FakeDialogs(), shell);

        status.AddFoldersCommand.Execute(null);

        Assert.Equal(["folders"], shell.Calls);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task SigningOutAsksFirstAndStaysSignedInWhenDeclined(bool confirms, bool signedIn)
    {
        var model = await new AppWorld().SignedInAsync();
        var dialogs = new FakeDialogs { Confirms = confirms };
        using var status = new StatusViewModel(model, dialogs, new FakeShell());

        await status.SignOutCommand.ExecuteAsync(null);

        Assert.Single(dialogs.Shown);
        Assert.Equal(signedIn, model.SignedIn);
    }
}
