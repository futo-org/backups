using System.Globalization;
using System.Runtime.ExceptionServices;

using FutoBackups.Core;
using FutoBackups.Core.State;
using FutoBackups.Core.Strings;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Keyring;

public sealed class LinuxSecretStore(PreferredSecrets secrets) : ISecretStore
{
    private readonly Lock gate = new();
    private Dictionary<SecretKey, Func<string?>>? preloaded;

    public SecretStorage Storage => secrets.Storage;

    public async Task PrepareAsync(IReadOnlyList<SecretKey> keys)
    {
        var read = await Task.Run(() => Preload(keys)).ConfigureAwait(false);
        lock (gate)
        {
            preloaded = read;
        }
    }

    public void EndStartup()
    {
        lock (gate)
        {
            preloaded = null;
        }
    }

    public string? Get(SecretKey key)
    {
        Func<string?>? read = null;
        lock (gate)
        {
            preloaded?.TryGetValue(key, out read);
        }

        return WithReadableFailure(() => read is null ? secrets.Get(key.Name()) : read());
    }

    public void Set(SecretKey key, string value)
    {
        Forget(key);
        WithReadableFailure(() => secrets.Set(key.Name(), value));
        Remember(key, value);
    }

    public async Task SetAsync(SecretKey key, string value, CancellationToken cancellationToken)
    {
        Forget(key);
        try
        {
            await secrets.SetAsync(key.Name(), value, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (PreferredSecrets.IsKeyringFailure(error))
        {
            throw ReadableFailure(error);
        }

        Remember(key, value);
    }

    public void Delete(SecretKey key)
    {
        Forget(key);
        WithReadableFailure(() => secrets.Delete(key.Name()));
        Remember(key, null);
    }

    public async Task DeleteAsync(SecretKey key)
    {
        Forget(key);
        try
        {
            await secrets.DeleteAsync(key.Name()).ConfigureAwait(false);
        }
        catch (Exception error) when (PreferredSecrets.IsKeyringFailure(error))
        {
            throw ReadableFailure(error);
        }

        Remember(key, null);
    }

    public string FailureMessage(Exception error) => error switch
    {
        SecretStoreException readable => readable.Message,
        SecretLockedException or DBusErrorReplyException { ErrorName: SecretService.IsLockedError } => Text.ErrorKeyringLocked,
        SecretPromptDismissedException => Text.ErrorKeyringRequestDismissed,
        _ when PreferredSecrets.IsKeyringFailure(error) => string.Format(CultureInfo.CurrentCulture, Text.ErrorCouldNotUseCredentialManager, error.Message),
        _ => ErrorMessage.LocalText(error) ?? string.Format(CultureInfo.CurrentCulture, Text.ErrorLocalProblem, error.Message),
    };

    private SecretStoreException ReadableFailure(Exception error) => new(FailureMessage(error), error);

    private T WithReadableFailure<T>(Func<T> call)
    {
        try
        {
            return call();
        }
        catch (Exception error) when (PreferredSecrets.IsKeyringFailure(error))
        {
            throw ReadableFailure(error);
        }
    }

    private void WithReadableFailure(Action call) => WithReadableFailure(() =>
    {
        call();
        return true;
    });

    private Dictionary<SecretKey, Func<string?>> Preload(IReadOnlyList<SecretKey> keys)
    {
        try
        {
            secrets.Choose();
        }
        catch (Exception error)
        {
            var failure = Rethrow(error);
            return keys.ToDictionary(key => key, _ => failure);
        }

        return ReadUntilOneFails(keys);
    }

    private Dictionary<SecretKey, Func<string?>> ReadUntilOneFails(IReadOnlyList<SecretKey> keys)
    {
        var read = new Dictionary<SecretKey, Func<string?>>();
        Func<string?>? failure = null;
        foreach (var key in keys)
        {
            if (failure is not null)
            {
                read[key] = failure;
                continue;
            }

            try
            {
                var value = secrets.Get(key.Name());
                read[key] = () => value;
            }
            catch (Exception error)
            {
                failure = Rethrow(error);
                read[key] = failure;
            }
        }

        return read;
    }

    private void Forget(SecretKey key)
    {
        lock (gate)
        {
            preloaded?.Remove(key);
        }
    }

    private void Remember(SecretKey key, string? value)
    {
        lock (gate)
        {
            if (preloaded is not null)
            {
                preloaded[key] = () => value;
            }
        }
    }

    private static Func<string?> Rethrow(Exception error)
    {
        var captured = ExceptionDispatchInfo.Capture(error);
        return () =>
        {
            captured.Throw();
            return null;
        };
    }
}
