using System.ComponentModel;
using System.Windows.Input;

using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core.Strings;
using FutoBackups.Linux.Binding;
using FutoBackups.Linux.Widgets;
using FutoBackups.Presentation.ViewModels;

namespace FutoBackups.Linux.Pages.Settings;

public sealed class SettingsContext(AppServices services, SettingsViewModel settings, SpeedTestViewModel speedTest, Bindings bindings, Func<Adw.ToastOverlay> toasts)
{
    private readonly List<Action<bool>> compactWatchers = [];

    public AppServices Services => services;

    public SettingsViewModel Settings => settings;

    public SpeedTestViewModel SpeedTest => speedTest;

    public Bindings Bindings => bindings;

    public Func<Adw.ToastOverlay> Toasts => toasts;

    public bool Compact
    {
        get;
        set
        {
            if (field == value) return;
            field = value;
            foreach (var watcher in compactWatchers)
            {
                watcher(value);
            }
        }
    }

    public void WhenCompact(Action<bool> apply)
    {
        compactWatchers.Add(apply);
        apply(Compact);
    }

    public static Adw.PreferencesGroup Group(string name, string? title = null, string? description = null)
    {
        var group = Adw.PreferencesGroup.New();
        group.SetName(name);
        group.SetHexpand(true);
        if (title is not null)
        {
            group.SetTitle(Markup.Plain(title));
        }

        if (description is not null)
        {
            group.SetDescription(Markup.Plain(description));
        }

        return group;
    }

    public static Gtk.Button Button(string label, params string[] cssClasses)
    {
        var button = Gtk.Button.NewWithLabel(label);
        button.SetValign(Gtk.Align.Center);
        foreach (var cssClass in cssClasses)
        {
            button.AddCssClass(cssClass);
        }

        return button;
    }

    public static Gtk.Image Decoration(string[] icon, params string[] cssClasses)
    {
        var image = LinuxIcons.Image(icon);
        foreach (var cssClass in cssClasses)
        {
            image.AddCssClass(cssClass);
        }

        A11y.Hidden(image);
        return image;
    }

    public static Gtk.Entry SuffixEntry(Adw.ActionRow row, string name, int widthChars, string title, string? description)
    {
        var entry = Gtk.Entry.New();
        entry.SetName(name);
        entry.SetValign(Gtk.Align.Center);
        entry.SetWidthChars(widthChars);
        entry.SetMaxWidthChars(widthChars);
        entry.SetInputHints(Gtk.InputHints.NoEmoji);
        A11y.Label(entry, title);
        if (description is not null)
        {
            A11y.Description(entry, description);
        }

        row.AddSuffix(entry);
        row.SetActivatableWidget(entry);
        return entry;
    }

    public void Draft(Gtk.Entry entry, TextSetting setting)
    {
        bindings.Entry(entry, setting, nameof(TextSetting.Draft), () => setting.Draft, value => setting.Draft = value);
        bindings.CssClass(entry, "error", setting, nameof(TextSetting.HasError), () => setting.HasError);
        OnEnter(entry, () => SettingsDrafts.CommitAsync(setting));
        var focus = Gtk.EventControllerFocus.New();
        bindings.Signal<Gtk.EventControllerFocus>(handler => focus.OnLeave += handler, handler => focus.OnLeave -= handler, (_, _) => _ = Guard.Task(SettingsDrafts.CommitAsync(setting)));
        entry.AddController(focus);
        ToastWhenSaved(entry, setting, nameof(TextSetting.IsSaved), () => setting.IsSaved);
    }

    public void OnEnter(Gtk.Entry entry, Func<Task> commit)
    {
        bindings.Signal<Gtk.Entry>(handler => entry.OnActivate += handler, handler => entry.OnActivate -= handler, (_, _) => _ = Guard.Task(commit()));
    }

    public void Message(MessageRow row, INotifyPropertyChanged source, string property, Func<string?> error) =>
        bindings.On(source, property, () => row.Set(error() ?? string.Empty));

    public void ToastWhenSaved(Gtk.Widget announcer, INotifyPropertyChanged source, string property, Func<bool> saved)
    {
        var shown = saved();
        bindings.On(source, property, () =>
        {
            var now = saved();
            if (now && !shown)
            {
                var toast = Toaster.Plain(Text.CommonSaved);
                toast.SetTimeout(2);
                Toaster.Add(toasts(), toast);
                A11y.Announce(announcer, Text.CommonSaved, Gtk.AccessibleAnnouncementPriority.Medium);
            }

            shown = now;
        });
    }

    public Action Activates(Adw.ActionRow row, ICommand command, Func<bool>? extra = null, INotifyPropertyChanged? source = null, string[]? names = null, bool opensDialog = false)
    {
        row.SetActivatable(true);
        row.AddSuffix(Decoration(LinuxIcons.Next));
        bool Available() => extra?.Invoke() ?? true;
        void Refresh() => row.SetSensitive(Available() && (command.CanExecute(null) || (opensDialog && command is IAsyncRelayCommand { IsRunning: true })));
        void CanExecuteChanged(object? sender, EventArgs args) => Refresh();
        command.CanExecuteChanged += CanExecuteChanged;
        bindings.OnDispose(() => command.CanExecuteChanged -= CanExecuteChanged);
        if (source is not null && names is not null)
        {
            bindings.On(source, names, Refresh);
        }
        else
        {
            Refresh();
        }

        bindings.Signal<Adw.ActionRow>(handler => row.OnActivated += handler, handler => row.OnActivated -= handler, (_, _) =>
        {
            if (Available() && command.CanExecute(null))
            {
                command.Execute(null);
            }
        });
        return Refresh;
    }
}
