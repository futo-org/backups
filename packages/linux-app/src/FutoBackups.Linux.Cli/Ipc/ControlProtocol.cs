using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;

using FutoBackups.Linux.Cli.Output;

namespace FutoBackups.Linux.Cli.Ipc;

internal sealed record Greeting(Hello Hello);
internal sealed record Hello(int Protocol, string Version);
internal sealed record HostRequest(int Protocol, string[] Arguments, bool Interactive, bool StandardInput);
internal sealed record HostEvent(string Kind, string? Text = null, int? Exit = null, AccountResult? Setup = null)
{
    public override string ToString() => Kind;
}

internal sealed record Answer([property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Input)
{
    public override string ToString() => nameof(Answer);
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull, RespectRequiredConstructorParameters = true,
    RespectNullableAnnotations = true, AllowDuplicateProperties = false)]
[JsonSerializable(typeof(Greeting))]
[JsonSerializable(typeof(HostRequest))]
[JsonSerializable(typeof(HostEvent))]
[JsonSerializable(typeof(Answer))]
internal sealed partial class ControlJsonContext : JsonSerializerContext;

internal sealed class ControlProtocol(Stream stream)
{
    public const int Version = 1;
    public const string Setup = "setup";
    public const string Output = "stdout";
    public const string Error = "stderr";
    public const string Line = "line";
    public const string Hidden = "hidden";
    public const string StandardInput = "stdin";
    public const string Result = "result";
    public const string Failed = "failed";
    public const string Incompatible = "incompatible";
    public const int ByteLimit = 65536;
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);

    private static readonly byte[] Newline = "\n"u8.ToArray();
    private readonly byte[] buffer = new byte[ByteLimit + 1];
    private int start;
    private int end;

    public async Task<T> ReadAsync<T>(JsonTypeInfo<T> type, CancellationToken cancellation)
    {
        var scan = start;
        while (true)
        {
            var newline = Array.IndexOf(buffer, (byte)'\n', scan, end - scan);
            if (newline >= 0)
            {
                try
                {
                    return JsonSerializer.Deserialize(buffer.AsSpan(start, newline - start), type) ?? throw new InvalidDataException();
                }
                finally
                {
                    buffer.AsSpan(start, newline - start).Clear();
                    start = newline + 1;
                }
            }

            if (start != 0)
            {
                buffer.AsSpan(start, end - start).CopyTo(buffer);
                end -= start;
                buffer.AsSpan(end, start).Clear();
                start = 0;
            }

            if (end == buffer.Length) throw new InvalidDataException();
            scan = end;
            var count = await stream.ReadAsync(buffer.AsMemory(end), cancellation);
            if (count == 0) throw new EndOfStreamException();
            end += count;
        }
    }

    public async Task WriteAsync<T>(T value, JsonTypeInfo<T> type, CancellationToken cancellation)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value, type);
        try
        {
            if (bytes.Length > ByteLimit) throw new InvalidDataException();
            await stream.WriteAsync(bytes, cancellation);
            await stream.WriteAsync(Newline, cancellation);
        }
        finally
        {
            Array.Clear(bytes);
        }
    }

    public static uint PeerUser(Socket socket)
    {
        const int socketLevel = 1;
        const int peerCredentials = 17;
        Span<byte> credentials = stackalloc byte[12];
        if (socket.GetRawSocketOption(socketLevel, peerCredentials, credentials) != credentials.Length) throw new IOException();
        return BitConverter.ToUInt32(credentials[4..]);
    }
}
