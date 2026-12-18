using FutoBackups.Core.Engine;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public readonly record struct ChartPoint(double X, double Y);

public static class ChartGeometry
{
    public const int Height = 64;

    public static IReadOnlyList<ChartPoint> Points(UploadSpeed? speed, int width, int height)
    {
        if (speed is not { Points.Count: >= 2 } shown || width <= 0 || height <= 2) return [];
        var ceiling = shown.ChartCeiling;
        var usable = height - 2.0;
        return shown.Points
            .Select(point => new ChartPoint(
                (UploadSpeed.HistorySeconds - point.SecondsAgo) / UploadSpeed.HistorySeconds * width,
                1 + usable - (Math.Clamp(point.BytesPerSecond / ceiling, 0, 1) * usable)))
            .ToList();
    }
}

public sealed class UploadSpeedChart : IDisposable
{
    private const double AreaAlpha = 0.15;

    private readonly StatusViewModel status;
    private readonly Bindings bindings = new();

    public UploadSpeedChart(StatusViewModel status)
    {
        this.status = status;
        Root = Gtk.DrawingArea.New();
        Root.SetHexpand(true);
        Root.SetValign(Gtk.Align.Center);
        Root.SetContentHeight(ChartGeometry.Height);
        Root.AddCssClass("accent");
        A11y.Hidden(Root);
        Root.SetDrawFunc((_, context, width, height) => Draw(context, width, height));
        bindings.On(status, nameof(StatusViewModel.Speed), Root.QueueDraw);
        var style = Adw.StyleManager.GetDefault();
        bindings.Notify(style, "dark", Root.QueueDraw);
        if (Versions.Adw(6))
        {
            bindings.Notify(style, "accent-color", Root.QueueDraw);
        }
    }

    public Gtk.DrawingArea Root { get; }

    public void Dispose()
    {
        bindings.Dispose();
        Root.SetDrawFunc(null);
    }

    private void Draw(Cairo.Context context, int width, int height)
    {
        try
        {
            var points = ChartGeometry.Points(status.Speed, width, height);
            if (points.Count < 2) return;
            Root.GetColor(out var accent);
            context.MoveTo(points[0].X, height);
            foreach (var point in points)
            {
                context.LineTo(point.X, point.Y);
            }

            context.LineTo(points[^1].X, height);
            context.ClosePath();
            context.SetSourceRgba(accent.Red, accent.Green, accent.Blue, accent.Alpha * AreaAlpha);
            context.Fill();

            context.MoveTo(points[0].X, points[0].Y);
            foreach (var point in points.Skip(1))
            {
                context.LineTo(point.X, point.Y);
            }

            context.LineWidth = 2;
            context.LineJoin = Cairo.LineJoin.Round;
            context.LineCap = Cairo.LineCap.Round;
            context.SetSourceRgba(accent.Red, accent.Green, accent.Blue, accent.Alpha);
            context.Stroke();
        }
        catch (Exception error)
        {
            Guard.OnUnhandled(error, "ui");
        }
    }
}
