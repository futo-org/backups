using System.Globalization;

namespace FutoBackups.Core.SpeedTests;

public sealed record SpeedTestRow(int Connections, string Upload, string Download, bool IsYourSetting)
{
    public string ConnectionsText => Connections.ToString(CultureInfo.CurrentCulture);

    public static IReadOnlyList<SpeedTestRow> For(SpeedTestMeasurement? upload, SpeedTestMeasurement? download, int? yourSetting, string unmeasured)
    {
        return Stages(upload).Concat(Stages(download))
            .Select(stage => stage.Connections)
            .Distinct()
            .Order()
            .Select(connections => new SpeedTestRow(connections, Speed(upload, connections), Speed(download, connections), connections == yourSetting))
            .ToList();

        string Speed(SpeedTestMeasurement? measurement, int connections) =>
            Stages(measurement).FirstOrDefault(stage => stage.Connections == connections) is { } stage
                ? SpeedTestText.Speed(stage, measurement!.MaxBitsPerSecond) : unmeasured;
    }

    private static IReadOnlyList<SpeedTestStage> Stages(SpeedTestMeasurement? measurement) => measurement?.Stages ?? [];
}
