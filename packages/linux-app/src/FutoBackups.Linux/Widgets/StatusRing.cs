using FutoBackups.Core.Status;
using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Widgets;

public enum RingMode
{
    Static,
    Progress,
    Busy,
}

public readonly record struct RingArc(double Start, double End);

public static class RingGeometry
{
    public const double Top = -Math.PI / 2;
    public const double BusyTurn = 0.28;
    public const double BusyPeriodSeconds = 1.1;
    public const double SmallestSweep = 0.02;
    public const int SmallestWithPercent = 64;
    public const double StaticIconShare = 0.4;
    public const double BusyIconShare = 0.32;

    public static RingMode ModeOf(bool hasProgress, bool showsBusyRing) => hasProgress ? RingMode.Progress : showsBusyRing ? RingMode.Busy : RingMode.Static;

    public static string TintClass(RingMode mode, StatusTint tint) => mode != RingMode.Static ? "accent" : tint switch
    {
        StatusTint.Accent => "accent",
        StatusTint.Success => "success",
        StatusTint.Caution => "warning",
        StatusTint.Critical => "error",
        _ => "dim-label",
    };

    public static int IconSize(int diameter, RingMode mode) => 16 * (int)Math.Round((mode == RingMode.Busy ? BusyIconShare : StaticIconShare) * diameter / 16, MidpointRounding.AwayFromZero);

    public static double Thickness(int diameter) => Math.Max(2, diameter / 18.0);

    public static double Radius(int width, int height, double thickness) => (Math.Min(width, height) / 2.0) - (thickness / 2);

    public static bool HasTrack(RingMode mode) => mode != RingMode.Static;

    public static double TrackAlpha(bool highContrast) => highContrast ? 0.5 : 0.15;

    public static bool ShowsPercent(RingMode mode, int diameter) => mode == RingMode.Progress && diameter >= SmallestWithPercent;

    public static RingArc Arc(RingMode mode, double shown, long frameMicroseconds, bool animating)
    {
        switch (mode)
        {
            case RingMode.Progress:
                return new RingArc(Top, Top + (2 * Math.PI * Math.Max(SmallestSweep, Math.Clamp(shown, 0, 1))));
            case RingMode.Busy:
                var start = animating ? Top + (2 * Math.PI * (frameMicroseconds / 1e6 % BusyPeriodSeconds) / BusyPeriodSeconds) : Top;
                return new RingArc(start, start + (2 * Math.PI * BusyTurn));
            default:
                return new RingArc(Top, Top + (2 * Math.PI));
        }
    }
}

public sealed class StatusRing : IDisposable
{
    private const uint AnimationMilliseconds = 400;

    private readonly StatusViewModel status;
    private readonly int diameter;
    private readonly Bindings bindings = new();
    private readonly Gtk.DrawingArea ring;
    private readonly Gtk.Image icon;
    private readonly Gtk.Label percent;
    private readonly Gtk.ProgressBar progress;
    private readonly Adw.CallbackAnimationTarget animationTarget;
    private readonly Adw.TimedAnimation animation;
    private readonly Gtk.Settings settings;
    private RingMode mode;
    private string? tintClass;
    private StatusIcon? shownIcon;
    private double shown;
    private long frameMicroseconds;
    private uint tick;
    private bool disposed;

    public StatusRing(StatusViewModel status, int diameter = 112)
    {
        this.status = status;
        this.diameter = diameter;
        settings = Gtk.Settings.GetDefault() ?? throw new InvalidOperationException("GTK has no default settings");

        ring = Gtk.DrawingArea.New();
        ring.SetContentWidth(diameter);
        ring.SetContentHeight(diameter);
        A11y.Hidden(ring);
        icon = Gtk.Image.New();
        icon.SetHalign(Gtk.Align.Center);
        icon.SetValign(Gtk.Align.Center);
        icon.SetCanTarget(false);
        A11y.Hidden(icon);
        percent = Gtk.Label.New(null);
        percent.AddCssClass("title-2");
        percent.AddCssClass("numeric");
        percent.SetHalign(Gtk.Align.Center);
        percent.SetValign(Gtk.Align.Center);
        percent.SetCanTarget(false);
        A11y.Hidden(percent);
        progress = Gtk.ProgressBar.New();
        progress.SetOpacity(0);
        progress.SetCanTarget(false);
        progress.SetValign(Gtk.Align.Center);
        A11y.Label(progress, Text.OverviewProgress);

        Root = Gtk.Overlay.New();
        Root.SetHalign(Gtk.Align.Center);
        Root.SetValign(Gtk.Align.Center);
        Root.SetChild(ring);
        Root.AddOverlay(progress);
        Root.AddOverlay(icon);
        Root.AddOverlay(percent);

        animationTarget = Adw.CallbackAnimationTarget.New(value =>
        {
            if (disposed) return;
            shown = value;
            ring.QueueDraw();
        });
        animation = Adw.TimedAnimation.New(ring, 0, 0, AnimationMilliseconds, animationTarget);
        animation.SetEasing(Adw.Easing.EaseOutCubic);
        ring.SetDrawFunc((_, context, width, height) => Draw(context, width, height));

        bindings.On(
            status,
            [nameof(StatusViewModel.ShowsStatusRing), nameof(StatusViewModel.HasProgress), nameof(StatusViewModel.ShowsBusyRing), nameof(StatusViewModel.ProgressPercent), nameof(StatusViewModel.ProgressText), nameof(StatusViewModel.Icon), nameof(StatusViewModel.Tint)],
            Update);
        Motion.Watch(bindings, settings, UpdateSpinning);
        var style = Adw.StyleManager.GetDefault();
        bindings.Notify(style, "dark", ring.QueueDraw);
        bindings.Notify(style, "high-contrast", ring.QueueDraw);
        if (Versions.Adw(6))
        {
            bindings.Notify(style, "accent-color", ring.QueueDraw);
        }

        bindings.OnDispose(StopSpinning);
    }

    public Gtk.Overlay Root { get; }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        bindings.Dispose();
        animation.Pause();
        ring.SetDrawFunc(null);
        animation.Dispose();
        animationTarget.Dispose();
    }

    private void Update()
    {
        mode = RingGeometry.ModeOf(status.HasProgress, status.ShowsBusyRing);
        SetTint(RingGeometry.TintClass(mode, status.Tint));
        if (shownIcon != status.Icon)
        {
            shownIcon = status.Icon;
            icon.SetFromGicon(LinuxIcons.ForStatus(status.Icon));
        }

        icon.SetPixelSize(RingGeometry.IconSize(diameter, mode));
        icon.SetVisible(mode != RingMode.Progress);
        percent.SetText(status.ProgressText);
        percent.SetVisible(RingGeometry.ShowsPercent(mode, diameter));
        progress.SetVisible(mode == RingMode.Progress);
        if (mode == RingMode.Progress)
        {
            var target = status.ProgressPercent / 100;
            Animate(target);
            progress.SetFraction(Math.Clamp(target, 0, 1));
            A11y.Range(progress, 0, 1, Math.Clamp(target, 0, 1), status.ProgressText);
        }
        else
        {
            animation.Pause();
            animation.SetValueTo(0);
            shown = 0;
        }

        UpdateSpinning();
        ring.QueueDraw();
    }

    private void Animate(double target)
    {
        var playing = animation.GetState() == Adw.AnimationState.Playing;
        if (Same(animation.GetValueTo(), target) && (playing || Same(shown, target))) return;
        animation.Pause();
        animation.SetValueFrom(shown);
        animation.SetValueTo(target);
        animation.Reset();
        animation.Play();
    }

    private static bool Same(double first, double second) => Math.Abs(first - second) < 1e-9;

    private void SetTint(string next)
    {
        if (tintClass == next) return;
        foreach (var widget in new Gtk.Widget[] { ring, icon })
        {
            if (tintClass is not null)
            {
                widget.RemoveCssClass(tintClass);
            }

            widget.AddCssClass(next);
        }

        tintClass = next;
    }

    private void UpdateSpinning()
    {
        if (mode == RingMode.Busy && Motion.AnimationsEnabled(settings))
        {
            if (tick == 0)
            {
                tick = ring.AddTickCallback((_, clock) =>
                {
                    frameMicroseconds = clock.GetFrameTime();
                    ring.QueueDraw();
                    return true;
                });
            }

            return;
        }

        StopSpinning();
        ring.QueueDraw();
    }

    private void StopSpinning()
    {
        if (tick == 0) return;
        ring.RemoveTickCallback(tick);
        tick = 0;
    }

    private void Draw(Cairo.Context context, int width, int height)
    {
        try
        {
            var thickness = RingGeometry.Thickness(diameter);
            var radius = RingGeometry.Radius(width, height, thickness);
            if (radius <= 0) return;
            var x = width / 2.0;
            var y = height / 2.0;
            context.LineWidth = thickness;
            if (RingGeometry.HasTrack(mode))
            {
                Root.GetColor(out var foreground);
                context.SetSourceRgba(foreground.Red, foreground.Green, foreground.Blue, foreground.Alpha * RingGeometry.TrackAlpha(Adw.StyleManager.GetDefault().GetHighContrast()));
                context.Arc(x, y, radius, 0, 2 * Math.PI);
                context.Stroke();
            }

            ring.GetColor(out var tint);
            context.SetSourceRgba(tint.Red, tint.Green, tint.Blue, tint.Alpha);
            context.LineCap = Cairo.LineCap.Round;
            var arc = RingGeometry.Arc(mode, shown, frameMicroseconds, tick != 0);
            context.Arc(x, y, radius, arc.Start, arc.End);
            context.Stroke();
        }
        catch (Exception error)
        {
            Guard.OnUnhandled(error, "ui");
        }
    }
}
