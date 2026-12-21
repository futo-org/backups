using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

using XenoAtom.Terminal;
using XenoAtom.Terminal.UI;
using XenoAtom.Terminal.UI.Controls;
using XenoAtom.Terminal.UI.Layout;
using XenoAtom.Terminal.UI.Styling;

using static FutoBackups.Linux.Cli.Output.OperationOutput;

namespace FutoBackups.Linux.Cli.Service;

internal sealed partial class BackupWindow
{
    private Dialog Popup(string heading)
    {
        var dialog = new Dialog().Title(Label(heading)).IsModal(true).Width(Math.Min(68, Math.Max(30, Root.Bounds.Width - 4))).Padding(1);
        dialog.KeyDown((_, e) =>
        {
            if (e.Key != TerminalKey.Escape) return;
            e.Handled = true;
            dialog.Close();
        });
        return dialog;
    }

    private static void WithScroll(Dialog dialog, Visual message, Visual buttons)
    {
        var scroll = new ScrollViewer(message, focusable: false).HorizontalScrollEnabled(false);
        dialog.Content = new DockLayout().Bottom(buttons).Content(scroll);
        dialog.KeyDown((_, e) =>
        {
            if (e.Key is not (TerminalKey.Up or TerminalKey.Down)) return;
            scroll.VerticalOffset = Math.Max(0, scroll.VerticalOffset + (e.Key == TerminalKey.Down ? 1 : -1));
            e.Handled = true;
        });
    }

    private void Info(string heading, string text)
    {
        var dialog = Popup(heading);
        var close = new Button(Text.CliTuiClose).Click(dialog.Close);
        var lines = new VStack([.. text.Split('\n').Select(line => Label(line))]);
        WithScroll(dialog, lines, close);
        dialog.Height = Math.Max(7, Math.Min(Root.Bounds.Height - 2, 14));
        dialog.Show();
        Root.App?.Focus(close);
    }

    private void Confirm(string question, Action confirmed)
    {
        var dialog = Popup(Text.CliTuiConfirm);
        var cancel = new Button(Text.CliTuiCancel).Click(dialog.Close);
        var accept = new Button(Text.CliTuiConfirm).Tone(ControlTone.Primary).Click(() =>
        {
            dialog.Close();
            confirmed();
        });
        WithScroll(dialog, Label(question), new HStack(cancel, accept).Spacing(2));
        dialog.Show();
        Root.App?.Focus(cancel);
    }

    private void Prompt(string heading, string help, Func<string, string?> submit)
    {
        var dialog = Popup(heading);
        var field = new TextBox().HorizontalAlignment(Align.Stretch);
        var message = Label(help);
        void Accept()
        {
            var value = field.Text ?? string.Empty;
            if (string.IsNullOrWhiteSpace(value) || value.Any(char.IsControl))
            {
                message.Text = Text.CliTuiPrompt;
                return;
            }
            dialog.Close();
            if (submit(value) is not { } error) return;
            message.Text = error;
            dialog.Show();
            Root.App?.Focus(field);
        }
        field.KeyDown((_, e) =>
        {
            if (e.Key != TerminalKey.Enter) return;
            e.Handled = true;
            Accept();
        });
        var buttons = new HStack(new Button(Text.CliTuiContinue).Tone(ControlTone.Primary).Click(Accept),
            new Button(Text.CliTuiCancel).Click(dialog.Close)).Spacing(2);
        dialog.Content = new VStack(message, field, buttons).Spacing(1);
        dialog.Show();
        Root.App?.Focus(field);
    }

    private void Menu(BackupStatusView item)
    {
        var dialog = Popup(Format(Text.CliTuiChoose, item.Name));
        var menu = new OptionList<string>([Text.CliTuiRunNow, item.Paused ? Text.CliTuiResumeJobs : Text.CliTuiPauseJobs,
            Text.CliTuiStopJob, Text.CliTuiHistory, Text.CliTuiSnapshots, Text.CliTuiSettings]);
        menu.ItemActivated((_, e) =>
        {
            dialog.Close();
            if (e.Index >= 3) Select((Page)(e.Index - 2));
            else Action(item, e.Index switch { 0 => 'r', 1 => 'p', _ => 'c' });
        });
        dialog.Content = menu;
        dialog.Height = 10;
        dialog.Show();
        Root.App?.Focus(menu);
    }

    private void Action(BackupStatusView item, char key)
    {
        var name = item.Name;
        var (verb, question, success) = key switch
        {
            'r' => (Verbs.Run, Text.CliTuiRun, Text.CliJobQueued),
            'c' => (Verbs.Cancel, Text.CliTuiStop, Text.CliJobCancelled),
            _ when item.Paused => (Verbs.Resume, Text.CliTuiResume, Format(Text.CliTuiChanged, name)),
            _ => (Verbs.Pause, Text.CliTuiPause, Format(Text.CliTuiChanged, name)),
        };
        Confirm(Format(question, name), () =>
        {
            if (verb == Verbs.Run && !connected) PromptCommand([Verbs.Run, Verbs.Backup, name]);
            else if (verb == Verbs.Run) Change([verb, Verbs.Backup, name, Verbs.Detach], success);
            else Change([verb, Verbs.Backup, name], success);
        });
    }

    private void Change(string[] args, string success)
    {
        if (changing && args[0] != Verbs.Cancel)
        {
            Notify(Text.CliTuiBusy);
            return;
        }
        var owns = !changing;
        if (owns) changing = true;
        Notify(Format(Text.CliTuiPending, args[0]));
        execute(args, reply =>
        {
            if (owns) changing = false;
            if (reply.Exit == ExitCode.Done)
            {
                if (Current == Page.Settings) Load();
                if (!connected || args[0] == Verbs.BackupField) refresh();
            }
            Notify(reply.Error ?? (reply.Exit switch
            {
                ExitCode.Done => success,
                ExitCode.Warnings => Text.CliTuiRunFail,
                ExitCode.Cancelled => Text.CliCancelled,
                _ => Text.CliCommandFailed,
            }));
        });
    }

    private void Account(int choice)
    {
        switch (choice)
        {
            case 0: Setup(); break;
            case 1: PromptCommand([Verbs.Login]); break;
            case 2: AddBackup(); break;
            case 3: PromptCommand([Verbs.Key, Verbs.Verify]); break;
            case 4: Confirm(Text.CliTuiSignOut, () => PromptCommand([Verbs.Logout])); break;
            case 5: Confirm(Text.CliUnlinkHelp, () => PromptCommand([Verbs.Unlink])); break;
        }
    }

    private void AddBackup()
    {
        if (status.Value is not { SetUp: true })
        {
            Setup();
            return;
        }
        Prompt(Text.CliTuiAdd, Text.CliTuiInputHelp, name =>
        {
            if (!BackupOptions.ValidName(name)) return Text.CliInvalidName;
            if (status.Value?.Backups?.Any(item => item.Name == name) == true) return Text.CliBackupExists;
            Prompt(Text.CliTuiNewFolder, Text.CliTuiFolderTip, path =>
            {
                if (!Path.IsPathFullyQualified(path)) return Text.CliInvalidFolder;
                ChooseSchedule(name, path);
                return null;
            });
            return null;
        });
    }

    private void ChooseSchedule(string name, string folder)
    {
        Prompt(Text.CliTuiNewSchedule, Text.CliTuiScheduleTip, schedule =>
        {
            if (BackupOptions.ParseSchedule(schedule, clock) is null) return Text.CliInvalidSchedule;
            Prompt(Text.CliTuiNewRetention, Text.CliInvalidRetention, retention =>
            {
                if (BackupOptions.ParseRetention(retention) is null) return Text.CliInvalidRetention;
                Confirm(Format(Text.CliTuiAddConfirm, name, folder, schedule, retention), () =>
                {
                    Select(Page.Backups);
                    Change([Verbs.BackupField, Verbs.Add, name, Verbs.Folder, folder, Verbs.ScheduleOption, schedule, Verbs.Retention, retention],
                        Format(Text.CliBackupAdded, name));
                });
                return null;
            });
            return null;
        });
    }

    private void Rename(string name)
    {
        Prompt(Text.CliTuiNewName, Text.CliTuiInputHelp, next =>
        {
            if (!BackupOptions.ValidName(next)) return Text.CliInvalidName;
            Confirm(Format(Text.CliTuiRenameAsk, name, next),
                () => PromptCommand([Verbs.BackupField, Verbs.Rename, name, next]));
            return null;
        });
    }

    private void Setup() => Confirm(Text.CliTuiSetUpWarning, () => PromptCommand([Verbs.Setup]));

    private void PromptCommand(string[] args)
    {
        if (changing)
        {
            Notify(Text.CliTuiBusy);
            return;
        }
        foreground(args);
        Root.App?.Stop();
    }
}
