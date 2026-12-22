using System.Text.Json;

namespace FutoBackups.YuccaApi;

public static class SpeedTestJson
{
    public static SpeedTestResultDto? Read(JsonElement result) => result.Deserialize(YuccaJsonContext.Default.SpeedTestResultDto);

    public static string Write(SpeedTestResultDto result) => JsonSerializer.Serialize(result, YuccaJsonContext.Default.SpeedTestResultDto);
}
