using FutoBackups.Core.Engine;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Flow;

public sealed class ChooseBackupPage : IFlowPage
{
    private readonly FlowContext context;
    private readonly FormPage scaffold;
    private readonly Gtk.ListBox repositories;
    private readonly Reconciler<RepositoryItem, string, Gtk.ListBoxRow> rows;
    private readonly Dictionary<string, RepositoryRow> shown = [];
    private string? verifying;

    public ChooseBackupPage(FlowContext context)
    {
        this.context = context;
        var flow = context.Flow;
        scaffold = FormPage.Scrolling(context, FlowView.Choose, Text.FlowContinueExistingTitle, Text.FlowContinueExistingTitle, Text.FlowContinueExistingSubtitle);
        var bindings = scaffold.Bindings;
        bindings.Text(scaffold.Subtitle, flow, nameof(FlowViewModel.ContinueExistingSubtitle), () => flow.ContinueExistingSubtitle);
        repositories = Gtk.ListBox.New();
        repositories.AddCssClass("boxed-list");
        repositories.SetSelectionMode(Gtk.SelectionMode.None);
        rows = Reconciler.ForListBox<RepositoryItem, string>(repositories, item => item.Repository.Id, Create, Update);

        var error = scaffold.Error(flow, [nameof(FlowViewModel.ChooseError), nameof(FlowViewModel.HasChooseError)], () => flow.ChooseError);
        var startNew = FormPage.Pill(Text.FlowStartNewInstead);
        bindings.Command(startNew, flow.StartNewCommand, extra: () => !flow.ChooseRepositoryCommand.IsRunning, extraSource: flow.ChooseRepositoryCommand, extraNames: [nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning)]);
        var startRow = FormPage.Row(8, startNew, FormPage.Spinner(bindings, flow.StartNewCommand));

        var form = scaffold.Form;
        form.Append(repositories);
        form.Append(error);
        form.Append(startRow);

        bindings.On(flow, nameof(FlowViewModel.Repositories), () =>
        {
            rows.Reconcile(flow.Repositories);
            foreach (var gone in shown.Keys.Except(rows.Keys).ToList())
            {
                shown.Remove(gone, out var row);
                row?.Subscriptions.Dispose();
            }
        });
        bindings.On(flow.ChooseRepositoryCommand, nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning), () =>
        {
            if (!flow.ChooseRepositoryCommand.IsRunning)
            {
                verifying = null;
            }

            Refresh();
        });
        bindings.On(flow.StartNewCommand, nameof(CommunityToolkit.Mvvm.Input.IAsyncRelayCommand.IsRunning), Refresh);
        void CanExecuteChanged(object? sender, EventArgs args) => Refresh();
        flow.ChooseRepositoryCommand.CanExecuteChanged += CanExecuteChanged;
        bindings.OnDispose(() => flow.ChooseRepositoryCommand.CanExecuteChanged -= CanExecuteChanged);
    }

    public string Tag => scaffold.Tag;

    public Adw.NavigationPage Page => scaffold.Page;

    public void Focus()
    {
        if (repositories.GetRowAtIndex(0) is { } first)
        {
            first.GrabFocus();
        }
    }

    public void Dispose()
    {
        foreach (var row in shown.Values)
        {
            row.Subscriptions.Dispose();
        }

        scaffold.Dispose();
    }

    private static string Subtitle(RepositoryItem item)
    {
        var subtitle = item.Detail;
        if (item.HasStoredKey)
        {
            subtitle += "\n" + Text.FlowKeyStoredLocally;
        }

        if (item.HasEnteredKeyCheck)
        {
            subtitle += "\n" + item.EnteredKeyText;
        }

        return subtitle;
    }

    private Gtk.ListBoxRow Create(RepositoryItem item)
    {
        var row = Rows.Action(item.Name);
        row.SetActivatable(true);
        var icon = LinuxIcons.Image(LinuxIcons.Computer);
        icon.SetIconSize(Gtk.IconSize.Large);
        A11y.Hidden(icon);
        row.AddPrefix(icon);
        var thisPc = Gtk.Label.New(Text.FlowThisPc);
        thisPc.AddCssClass("caption-heading");
        thisPc.AddCssClass("tag-pill");
        thisPc.SetValign(Gtk.Align.Center);
        var spinner = Spinners.Create(16);
        spinner.SetValign(Gtk.Align.Center);
        var next = LinuxIcons.Image(LinuxIcons.Next);
        A11y.Hidden(next);
        row.AddSuffix(thisPc);
        row.AddSuffix(spinner);
        row.AddSuffix(next);
        var parts = new RepositoryRow(row, thisPc, spinner, next) { Item = item };
        shown[item.Repository.Id] = parts;
        void Activated(Adw.ActionRow sender, EventArgs args) => Choose(parts.Item);
        row.OnActivated += Activated;
        parts.Subscriptions.OnDispose(() => row.OnActivated -= Activated);
        Update(row, item);
        return row;
    }

    private void Update(Gtk.ListBoxRow row, RepositoryItem item)
    {
        var parts = shown[item.Repository.Id];
        parts.Item = item;
        var subtitle = Subtitle(item);
        parts.Row.SetTitle(item.Name);
        parts.Row.SetSubtitle(subtitle);
        parts.ThisPc.SetVisible(item.IsThisPc);
        A11y.Label(row, item.Name + ", " + subtitle);
        Show(parts);
    }

    private void Choose(RepositoryItem item)
    {
        var command = context.Flow.ChooseRepositoryCommand;
        if (!command.CanExecute(item) || context.Flow.StartNewCommand.IsRunning) return;
        verifying = item.Repository.Id;
        Refresh();
        command.Execute(item);
    }

    private void Refresh()
    {
        foreach (var parts in shown.Values)
        {
            Show(parts);
        }
    }

    private void Show(RepositoryRow parts)
    {
        var flow = context.Flow;
        var busy = verifying == parts.Item.Repository.Id || parts.Item.KeyCheck == StoredKeyCheck.Checking;
        parts.Spinner.SetVisible(busy);
        parts.Next.SetVisible(!busy);
        parts.Row.SetSensitive(flow.ChooseRepositoryCommand.CanExecute(parts.Item) && !flow.StartNewCommand.IsRunning);
    }

    private sealed class RepositoryRow(Adw.ActionRow row, Gtk.Label thisPc, Gtk.Widget spinner, Gtk.Image next)
    {
        public Adw.ActionRow Row => row;

        public Gtk.Label ThisPc => thisPc;

        public Gtk.Widget Spinner => spinner;

        public Gtk.Image Next => next;

        public Bindings Subscriptions { get; } = new();

        public required RepositoryItem Item { get; set; }
    }
}
