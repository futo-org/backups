using System.Globalization;
using System.Text.Json;

using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Cli.Host;
using FutoBackups.Linux.Cli.Output;
using FutoBackups.Linux.Cli.Syntax;

namespace FutoBackups.Linux.Cli.Commands;

internal sealed class SetupTerminal(ITerminal terminal, CommandLine command)
{
    public bool Interactive => !command.NonInteractive && terminal.Interactive;

    public void Waiting() => terminal.Error.WriteLine(Text.CliWaitingForAnotherCommand);

    public void Login(LoginState.Waiting step)
    {
        if (step.Url.Scheme != Uri.UriSchemeHttps && !(step.Url.Scheme == Uri.UriSchemeHttp && step.Url.IsLoopback) ||
            step.Url.UserInfo.Length != 0 || step.UserCode.Any(char.IsControl)) throw CommandFailure.Failed(Text.CliLoginFailed);
        terminal.Error.WriteLine(Format(Text.CliOpenToSignIn, step.Url.AbsoluteUri, step.UserCode));
        if (command.Json)
        {
            terminal.Output.WriteLine(JsonSerializer.Serialize(new LoginEvent(Verbs.Login, step.Url, step.UserCode), CliJsonContext.Default.LoginEvent));
            terminal.Output.Flush();
        }
    }

    public void Consent()
    {
        if (command.Has(Verbs.AcceptTelemetry)) return;
        if (!Interactive) throw CommandFailure.Input(Text.CliTelemetryRequired);
        terminal.Error.WriteLine(Text.FlowTelemetryTitle);
        terminal.Error.WriteLine(Text.FlowTelemetryCollects);
        terminal.Error.WriteLine(Text.FlowTelemetryNever);
        if (!Agree(Text.CliAgreeTelemetry)) throw CommandFailure.Input(Text.CliTelemetryRequired);
    }

    public string Prompt(string prompt, string fallback)
    {
        if (!Interactive) return fallback;
        terminal.Error.Write(Format(prompt, fallback));
        var answer = terminal.ReadLine()?.Trim() ?? throw CommandFailure.Input(Text.CliInputEnded);
        return answer.Length == 0 ? fallback : answer;
    }

    public void Excludes(int count)
    {
        if (Interactive) terminal.Error.WriteLine(Format(Text.CliExcludesCount, count));
    }

    public async Task<string> KeyAsync(AppModel model, Profile profile)
    {
        if (command.Value(Verbs.ImportKey) is { } path)
        {
            if (path == Verbs.StandardInput) return Normalize(terminal.ReadKeyInput());
            using var file = File.OpenText(path);
            return Normalize(KeyInput.Read(file));
        }

        if (command.Has(Verbs.SaveKey)) return await ReadKeyAsync(model);

        if (!Interactive) throw CommandFailure.Input(Text.CliKeyFlagRequired);
        if (!model.HasMasterKey && Agree(Text.CliHasKey))
        {
            while (true)
            {
                if (RepositoryKeys.NormalizedMasterKey(Hidden(Text.CliEnterKey)) is { } imported) return imported;
                terminal.Error.WriteLine(Text.ErrorInvalidRecoveryKey);
            }
        }

        var key = await ReadKeyAsync(model);
        terminal.Error.WriteLine(Format(Text.CliKeyVisibleToRoot, profile.SecretsFile));
        terminal.Error.WriteLine(Text.CliStoreKeySafely);
        foreach (var line in RepositoryKeys.DisplayLines(key)) terminal.Error.WriteLine(line);
        while (true)
        {
            var entered = Hidden(Text.CliConfirmKey);
            if (RepositoryKeys.Matches(entered, key)) return entered;
            terminal.Error.WriteLine(Text.CliKeyMismatch);
        }
    }

    public void Result(AccountResult result)
    {
        if (command.Json) JsonRenderer.Result(terminal.Output, result, CliJsonContext.Default.Account);
        else
        {
            if (result.Backups is { } names) terminal.Output.WriteLine(Format(Text.CliReconnected, string.Join(Verbs.NameSeparator, names)));
            else if (result.SetUp) terminal.Output.WriteLine(Format(Text.CliSetupComplete, result.Backup!));
            terminal.Output.WriteLine(result.SignedIn ? Text.CliSignedIn : Text.CliSignedOut);
            if (result.Ignored is { Length: > 0 }) terminal.Error.WriteLine(Format(Text.CliUnchanged, string.Join(' ', result.Ignored)));
        }
    }

    private static async Task<string> ReadKeyAsync(AppModel model) =>
        (await model.ReadRecoveryKeyAsync()).Key ?? throw CommandFailure.Storage(Text.CliStorageFailure);

    private static string Normalize(string value) =>
        RepositoryKeys.NormalizedMasterKey(value) ?? throw CommandFailure.Input(Text.ErrorInvalidRecoveryKey);

    public bool Agree(string prompt)
    {
        terminal.Error.Write(prompt);
        var answer = terminal.ReadLine()?.Trim() ?? throw CommandFailure.Input(Text.CliInputEnded);
        return string.Equals(answer, Text.CliYesShort, StringComparison.OrdinalIgnoreCase)
            || string.Equals(answer, Text.CliYesLong, StringComparison.OrdinalIgnoreCase);
    }

    public string Hidden(string prompt)
    {
        terminal.Error.Write(prompt);
        return terminal.ReadHidden() ?? throw CommandFailure.Input(Text.CliInputEnded);
    }

    private static string Format(string message, params object[] values) => string.Format(CultureInfo.CurrentCulture, message, values);
}
