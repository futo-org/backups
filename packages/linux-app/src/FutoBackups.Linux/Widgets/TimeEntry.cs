using System.ComponentModel;
using System.Globalization;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Widgets;

public static class ClockFormat
{
    public const string Schema = "org.gnome.desktop.interface";
    public const string Key = "clock-format";

    public static bool IsTwelveHour(string? userClockFormat, string shortTimePattern) => userClockFormat switch
    {
        "12h" => true,
        "24h" => false,
        _ => Unquoted(shortTimePattern).Contains('h', StringComparison.Ordinal),
    };

    public static string Format(TimeSpan time, bool twelve, CultureInfo culture)
    {
        if (!twelve) return string.Create(CultureInfo.InvariantCulture, $"{time.Hours:00}:{time.Minutes:00}");
        var (hour, pm) = TwelveHour(time.Hours);
        return string.Create(CultureInfo.InvariantCulture, $"{hour}:{time.Minutes:00} {Designator(pm, culture)}");
    }

    public static (int Hour, bool Pm) TwelveHour(int hour) => (hour % 12 == 0 ? 12 : hour % 12, hour >= 12);

    public static int TwentyFourHour(int hour, bool pm) => (hour % 12) + (pm ? 12 : 0);

    public static string Designator(bool pm, CultureInfo culture)
    {
        var designator = pm ? culture.DateTimeFormat.PMDesignator : culture.DateTimeFormat.AMDesignator;
        return designator.Length > 0 ? designator : pm ? "PM" : "AM";
    }

    private static string Unquoted(string pattern)
    {
        var kept = new System.Text.StringBuilder();
        char? quote = null;
        foreach (var character in pattern)
        {
            if (quote is { } open)
            {
                if (character == open)
                {
                    quote = null;
                }
            }
            else if (character is '\'' or '"')
            {
                quote = character;
            }
            else
            {
                kept.Append(character);
            }
        }

        return kept.ToString();
    }
}

public sealed class TimeDraft(Func<TimeSpan> get, Action<TimeSpan> set, Func<bool>? failed = null, Func<Task>? save = null)
{
    private TimeSpan? attempted;
    private TimeSpan opened;
    private Task? attemptSave;

    public bool IsOpen { get; private set; }

    public bool Twelve { get; private set; }

    public int Hour { get; private set; }

    public int Minute { get; private set; }

    public bool Pm { get; private set; }

    public TimeSpan Shown => attempted ?? get();

    public TimeSpan Value => new(Twelve ? ClockFormat.TwentyFourHour(Hour, Pm) : Hour, Minute, 0);

    private bool IsSaving => attemptSave is { IsCompleted: false };

    public void Open(bool twelve)
    {
        Twelve = twelve;
        // A rejected time reopens at the stored one, so choosing that again clears the error
        var time = opened = failed?.Invoke() == true && !IsSaving ? get() : Shown;
        (Hour, Pm) = twelve ? ClockFormat.TwelveHour(time.Hours) : (time.Hours, time.Hours >= 12);
        Minute = time.Minutes;
        IsOpen = true;
    }

    public void SetHour(int hour)
    {
        if (IsOpen)
        {
            Hour = hour;
        }
    }

    public void SetMinute(int minute)
    {
        if (IsOpen)
        {
            Minute = minute;
        }
    }

    public void SetPm(bool pm)
    {
        if (IsOpen)
        {
            Pm = pm;
        }
    }

    public bool Close()
    {
        if (!IsOpen) return false;
        IsOpen = false;
        var value = Value;
        // Once its save has finished, closing commits whatever the picker shows
        if (value == (IsSaving ? opened : get()) && (attempted is null || IsSaving)) return false;
        set(value);
        attemptSave = save?.Invoke();
        attempted = failed is not null && get() != value ? value : null;
        return true;
    }

    // An earlier save landing while this attempt is still being written must not drop it
    public void StoredChanged()
    {
        if (!IsSaving || get() == attempted)
        {
            attempted = null;
        }
    }

    public void FailureChanged()
    {
        if (failed?.Invoke() != true && !IsSaving)
        {
            attempted = null;
        }
    }
}

public sealed class TimeEntry : IDisposable
{
    private const int MinutePage = 15;
    private const int HourPage = 3;

    private readonly string accessiblePrefix;
    private readonly TimeDraft draft;
    private readonly Bindings bindings = new();
    private readonly Gtk.Popover popover;
    private readonly Gtk.SpinButton hour;
    private readonly Gtk.SpinButton minute;
    private readonly Gtk.Box meridiem;
    private readonly Gtk.ToggleButton am;
    private readonly Gtk.ToggleButton pm;
    private readonly Gio.Settings? clock;
    private bool loading;

    public TimeEntry(string accessiblePrefix, int minuteStep, Func<TimeSpan> get, Action<TimeSpan> set, INotifyPropertyChanged source, string property, Func<bool>? failed = null, string? failedProperty = null, Func<Task>? save = null)
    {
        this.accessiblePrefix = accessiblePrefix;
        draft = new TimeDraft(get, set, failed, save);
        clock = InterfaceSettings();

        hour = Spin(0, 23, 1, HourPage);
        A11y.Label(hour, Text.CommonHour);
        minute = Spin(0, 59, minuteStep, MinutePage);
        minute.SetSnapToTicks(false);
        A11y.Label(minute, Text.CommonMinute);
        var separator = Gtk.Label.New(":");
        separator.AddCssClass("title-3");
        A11y.Hidden(separator);
        am = Gtk.ToggleButton.NewWithLabel(ClockFormat.Designator(false, CultureInfo.CurrentCulture));
        pm = Gtk.ToggleButton.NewWithLabel(ClockFormat.Designator(true, CultureInfo.CurrentCulture));
        pm.SetGroup(am);
        meridiem = Gtk.Box.New(Gtk.Orientation.Vertical, 0);
        meridiem.AddCssClass("linked");
        meridiem.SetValign(Gtk.Align.Center);
        meridiem.Append(am);
        meridiem.Append(pm);

        var box = Gtk.Box.New(Gtk.Orientation.Horizontal, 6);
        box.SetMarginTop(12);
        box.SetMarginBottom(12);
        box.SetMarginStart(12);
        box.SetMarginEnd(12);
        box.Append(hour);
        box.Append(separator);
        box.Append(minute);
        box.Append(meridiem);
        popover = Gtk.Popover.New();
        popover.SetChild(box);

        Root = Gtk.MenuButton.New();
        Root.SetValign(Gtk.Align.Center);
        Root.SetAlwaysShowArrow(false);
        Root.SetPopover(popover);

        hour.OnOutput += static (spin, _) => Pad(spin, spin.GetAdjustment().GetUpper() > 12);
        minute.OnOutput += static (spin, _) => Pad(spin, true);
        hour.OnInput += static (spin, _) => KeepLast(spin);
        minute.OnInput += static (spin, _) => KeepLast(spin);
        bindings.Connect(hour, static (spin, edited) => spin.OnValueChanged += (_, _) => edited(), () => Edited(() => draft.SetHour(hour.GetValueAsInt())));
        bindings.Connect(minute, static (spin, edited) => spin.OnValueChanged += (_, _) => edited(), () => Edited(() => draft.SetMinute(minute.GetValueAsInt())));
        bindings.Connect(pm, static (toggle, edited) => toggle.OnToggled += (_, _) => edited(), () => Edited(() => draft.SetPm(pm.GetActive())));
        CloseOnEnter(bindings, hour, bindings.Relay(popover.Popdown));
        CloseOnEnter(bindings, minute, bindings.Relay(popover.Popdown));
        bindings.Connect(popover, static (shown, load) => shown.OnShow += (_, _) => load(), Load);
        bindings.Connect(popover, static (closed, commit) => closed.OnClosed += (_, _) => commit(), Commit);

        bindings.On(source, property, () =>
        {
            draft.StoredChanged();
            ShowTime();
        });
        if (failedProperty is not null)
        {
            bindings.On(source, failedProperty, () =>
            {
                draft.FailureChanged();
                ShowTime();
            });
        }

        if (clock is not null)
        {
            void ClockChanged(Gio.Settings sender, Gio.Settings.ChangedSignalArgs args)
            {
                if (args.Key == ClockFormat.Key)
                {
                    ShowTime();
                }
            }

            clock.OnChanged += ClockChanged;
            bindings.OnDispose(() => clock.OnChanged -= ClockChanged);
        }
    }

    public Gtk.MenuButton Root { get; }

    public void Dispose() => bindings.Dispose();

    private static void CloseOnEnter(Bindings bindings, Gtk.SpinButton spin, Action close)
    {
        var keys = Gtk.EventControllerKey.New();
        keys.SetPropagationPhase(Gtk.PropagationPhase.Capture);
        bool Pressed(Gtk.EventControllerKey sender, Gtk.EventControllerKey.KeyPressedSignalArgs args)
        {
            if (args.Keyval is not (Gdk.Constants.KEY_Return or Gdk.Constants.KEY_KP_Enter or Gdk.Constants.KEY_ISO_Enter)) return false;
            close();
            return true;
        }

        keys.OnKeyPressed += Pressed;
        spin.AddController(keys);
        bindings.OnDispose(() => keys.OnKeyPressed -= Pressed);
    }

    private static Gtk.SpinButton Spin(int lowest, int highest, int step, int page)
    {
        var spin = Gtk.SpinButton.NewWithRange(lowest, highest, step);
        spin.SetOrientation(Gtk.Orientation.Vertical);
        spin.SetNumeric(true);
        spin.SetWrap(true);
        spin.SetDigits(0);
        spin.SetWidthChars(2);
        spin.SetIncrements(step, page);
        return spin;
    }

    private static bool Pad(Gtk.SpinButton spin, bool padded)
    {
        if (!padded) return false;
        spin.SetText(spin.GetValueAsInt().ToString("00", CultureInfo.InvariantCulture));
        return true;
    }

    private static Gio.Settings? InterfaceSettings()
    {
        var schema = Gio.SettingsSchemaSource.GetDefault()?.Lookup(ClockFormat.Schema, true);
        return schema is not null && schema.HasKey(ClockFormat.Key) ? Gio.Settings.New(ClockFormat.Schema) : null;
    }

    private bool Twelve() => Twelve(clock, CultureInfo.CurrentCulture);

    internal static bool Twelve(Gio.Settings? clock, CultureInfo culture) =>
        ClockFormat.IsTwelveHour(clock?.GetString(ClockFormat.Key), culture.DateTimeFormat.ShortTimePattern);

    private void Edited(Action edit)
    {
        if (!loading)
        {
            edit();
        }
    }

    private static int KeepLast(Gtk.SpinButton spin)
    {
        if (string.IsNullOrWhiteSpace(spin.GetText()))
        {
            spin.SetText(spin.GetValueAsInt().ToString(CultureInfo.InvariantCulture));
        }

        return 0;
    }

    private void Commit()
    {
        hour.Update();
        minute.Update();
        draft.Close();
        ShowTime();
    }

    private void Load()
    {
        var twelve = Twelve();
        draft.Open(twelve);
        loading = true;
        try
        {
            hour.SetRange(twelve ? 1 : 0, twelve ? 12 : 23);
            hour.SetValue(draft.Hour);
            hour.Update();
            minute.SetValue(draft.Minute);
            minute.Update();
            meridiem.SetVisible(twelve);
            (draft.Pm ? pm : am).SetActive(true);
        }
        finally
        {
            loading = false;
        }
    }

    private void ShowTime()
    {
        var text = ClockFormat.Format(draft.Shown, Twelve(), CultureInfo.CurrentCulture);
        Root.SetLabel(text);
        A11y.Label(Root, $"{accessiblePrefix} {text}");
    }
}
