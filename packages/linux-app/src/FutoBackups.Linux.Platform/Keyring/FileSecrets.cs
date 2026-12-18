using System.Text.Json;

namespace FutoBackups.Linux.Platform.Keyring;

public sealed class FileSecrets(string path) : INamedSecrets
{
    private const UnixFileMode OwnerOnlyFile = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    private const UnixFileMode OwnerOnlyDirectory = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;

    private readonly Lock gate = new();

    public string FilePath => path;

    public SecretStorage Storage => SecretStorage.File;

    public IReadOnlyList<string> Names
    {
        get
        {
            lock (gate)
            {
                return Read().Keys.ToList();
            }
        }
    }

    public string? Get(string name)
    {
        lock (gate)
        {
            return Read().GetValueOrDefault(name);
        }
    }

    public void Set(string name, string value)
    {
        lock (gate)
        {
            var values = Read();
            values[name] = value;
            Write(values);
        }
    }

    public Task SetAsync(string name, string value, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        Set(name, value);
        return Task.CompletedTask;
    }

    public void Delete(string name)
    {
        lock (gate)
        {
            var values = Read();
            if (!values.Remove(name)) return;
            if (values.Count == 0)
            {
                File.Delete(path);
                foreach (var leftover in Directory.EnumerateFiles(Path.GetDirectoryName(path)!, $".{Path.GetFileName(path)}.*.tmp")) RemoveQuietly(leftover);
                return;
            }

            Write(values);
        }
    }

    private Dictionary<string, string> Read()
    {
        if (!File.Exists(path)) return [];
        return JsonSerializer.Deserialize(File.ReadAllText(path), SecretsJson.Default.DictionaryStringString) ?? [];
    }

    private void Write(Dictionary<string, string> values)
    {
        var directory = Path.GetDirectoryName(path)!;
        Directory.CreateDirectory(directory, OwnerOnlyDirectory);
        var temporary = Path.Combine(directory, $".{Path.GetFileName(path)}.{Guid.NewGuid():N}.tmp");
        var stream = new FileStream(temporary, new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None, UnixCreateMode = OwnerOnlyFile });
        try
        {
            using (stream)
            {
                File.SetUnixFileMode(stream.SafeFileHandle, OwnerOnlyFile);
                JsonSerializer.Serialize(stream, values, SecretsJson.Default.DictionaryStringString);
                stream.Flush(true);
            }

            File.Move(temporary, path, true);
        }
        catch
        {
            RemoveQuietly(temporary);
            throw;
        }
    }

    private static void RemoveQuietly(string file)
    {
        try
        {
            File.Delete(file);
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }
}
