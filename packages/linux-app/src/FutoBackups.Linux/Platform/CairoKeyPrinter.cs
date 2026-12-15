using FutoBackups.Presentation;

namespace FutoBackups.Linux.Platform;

public sealed class CairoKeyPrinter(WindowHost host) : IKeyPrinter
{
    private readonly HashSet<Gtk.PrintOperation> running = [];

    public Task<bool> PrintAsync(string title, IReadOnlyList<string> lines, string footer) =>
        Run(Operation(title, lines, footer), Gtk.PrintOperationAction.PrintDialog);

    public Task<bool> ExportAsync(string path, string title, IReadOnlyList<string> lines, string footer)
    {
        var operation = Operation(title, lines, footer);
        operation.SetExportFilename(path);
        return Run(operation, Gtk.PrintOperationAction.Export);
    }

    private static Gtk.PrintOperation Operation(string title, IReadOnlyList<string> lines, string footer)
    {
        var operation = Gtk.PrintOperation.New();
        operation.SetNPages(KeyPage.Pages);
        operation.SetJobName(title);
        operation.SetUnit(Gtk.Unit.Points);
        operation.SetUseFullPage(true);
        operation.SetAllowAsync(true);
        operation.OnDrawPage += (_, args) => KeyPage.Draw(args.Context.GetCairoContext(), args.Context.GetWidth(), args.Context.GetHeight(), title, lines, footer);
        return operation;
    }

    private Task<bool> Run(Gtk.PrintOperation operation, Gtk.PrintOperationAction action)
    {
        var printed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Finish(Gtk.PrintOperationResult result)
        {
            running.Remove(operation);
            if (result == Gtk.PrintOperationResult.Error)
            {
                Log.Warn("printing the recovery key failed");
            }

            printed.TrySetResult(result != Gtk.PrintOperationResult.Error);
        }

        running.Add(operation);
        operation.OnDone += (_, args) => Finish(args.Result);
        try
        {
            var result = operation.Run(action, host.Window);
            if (result != Gtk.PrintOperationResult.InProgress)
            {
                Finish(result);
            }
        }
        catch (GLib.GException error)
        {
            Log.Warn($"printing the recovery key failed: {error.Message}");
            Finish(Gtk.PrintOperationResult.Error);
        }

        return printed.Task;
    }
}
