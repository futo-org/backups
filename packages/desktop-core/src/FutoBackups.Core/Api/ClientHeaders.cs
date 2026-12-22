namespace FutoBackups.Core.Api;

public sealed record ClientHeaders(string App, string Version)
{
    public string ProxySetting => string.Join(',', Values.Select(header => $"{header.Key}:{header.Value}"));

    private IEnumerable<KeyValuePair<string, string>> Values =>
    [
        new("x-host-app", WithoutSeparators(App)),
        new("x-host-version", WithoutSeparators(Version)),
    ];

    public void AddTo(HttpClient http)
    {
        foreach (var (name, value) in Values)
        {
            http.DefaultRequestHeaders.Add(name, value);
        }
    }

    private static string WithoutSeparators(string value) =>
        string.Concat(value.Select(character => char.IsAsciiLetterOrDigit(character) || character is '.' or '-' or '+' or '_' ? character : '-'));
}
