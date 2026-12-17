using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Platform;
using FutoBackups.Presentation;

namespace FutoBackups.Linux.Dialogs;

public sealed record AlertResponse(string Id, string Label, Adw.ResponseAppearance Appearance = Adw.ResponseAppearance.Default);

public delegate Task<string> AlertPresenter(string heading, string body, IReadOnlyList<AlertResponse> responses, string defaultResponse, string closeResponse);

public static class Alerts
{
    public const string Cancel = "cancel";
    public const string Confirm = "confirm";
    public const string Keep = "keep";
    public const string Quit = "quit";
    public const string Close = "close";
    public const string Back = "back";

    public static Task<string> Show(WindowHost host, string heading, string body, IReadOnlyList<AlertResponse> responses, string defaultResponse, string closeResponse)
    {
        var dialog = Adw.AlertDialog.New(heading, body);
        A11y.DialogName(dialog, heading);
        foreach (var response in responses)
        {
            dialog.AddResponse(response.Id, response.Label);
            if (response.Appearance != Adw.ResponseAppearance.Default)
            {
                dialog.SetResponseAppearance(response.Id, response.Appearance);
            }
        }

        dialog.SetDefaultResponse(defaultResponse);
        dialog.SetCloseResponse(closeResponse);
        var answered = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        dialog.OnResponse += (_, args) => answered.TrySetResult(args.Response);
        if (host.Window is not { } window)
        {
            answered.TrySetResult(closeResponse);
            return answered.Task;
        }

        if (!window.GetVisible())
        {
            host.Show();
        }

        dialog.Present(window);
        return answered.Task;
    }

    public static async Task<bool> ConfirmAsync(LinuxDialogs dialogs, string title, string body, string confirm, string cancel, ConfirmKind kind)
    {
        var answer = await dialogs.AlertAsync(
            title,
            body,
            [new(Cancel, cancel), new(Confirm, confirm, kind == ConfirmKind.Destructive ? Adw.ResponseAppearance.Destructive : Adw.ResponseAppearance.Default)],
            Cancel,
            Cancel);
        return answer == Confirm;
    }

    public static async Task<bool> QuitWhileRunningAsync(LinuxDialogs dialogs, bool restoring)
    {
        var answer = await dialogs.AlertAsync(
            restoring ? Text.QuitDuringRestoreTitle : Text.QuitDuringBackupTitle,
            (restoring ? Text.OverviewCancelRestoreBody : Text.OverviewCancelBackupBody) + "\n\n" + Text.TrayQuitHelp,
            [new(Keep, Text.OverviewKeepGoing), new(Quit, Text.TrayQuit, Adw.ResponseAppearance.Destructive)],
            Keep,
            Keep);
        return answer == Quit;
    }

    public static async Task<bool> QuitWithUnsavedSettingsAsync(LinuxDialogs dialogs)
    {
        var answer = await dialogs.AlertAsync(
            Text.QuitUnsavedSettingsTitle,
            Text.QuitUnsavedSettingsBody,
            [new(Back, Text.QuitGoBack), new(Quit, Text.QuitAnyway, Adw.ResponseAppearance.Destructive)],
            Back,
            Back);
        return answer == Quit;
    }

    public static async Task<bool> QuitAsync(LinuxDialogs dialogs)
    {
        var answer = await dialogs.AlertAsync(
            Text.TrayQuit,
            Text.TrayQuitHelp,
            [new(Cancel, Text.CommonCancel), new(Quit, Text.FlowQuit, Adw.ResponseAppearance.Destructive)],
            Cancel,
            Cancel);
        return answer == Quit;
    }

    public static Task NoticeAsync(LinuxDialogs dialogs, string title, string body, string close) =>
        dialogs.AlertAsync(title, body, [new(Close, close)], Close, Close);
}
