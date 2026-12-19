using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace FutoBackups.Linux.Cli.Output;

internal static class JsonRenderer
{
    public static void Result<T>(TextWriter output, T result, JsonTypeInfo<ResultDocument<T>> type) =>
        output.WriteLine(Serialize(result, type));

    public static string Serialize<T>(T result, JsonTypeInfo<ResultDocument<T>> type) =>
        JsonSerializer.Serialize(new ResultDocument<T>(result), type);

    public static void Error(TextWriter output, string code, string message) =>
        output.WriteLine(JsonSerializer.Serialize(new ErrorDocument(new ErrorResult(code, message)), CliJsonContext.Default.ErrorDocument));
}
