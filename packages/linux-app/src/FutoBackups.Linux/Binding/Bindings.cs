using System.ComponentModel;
using System.Windows.Input;

using CommunityToolkit.Mvvm.Input;

namespace FutoBackups.Linux.Binding;

public sealed class Bindings : IDisposable
{
    private readonly List<IDisposable> handles = [];
    private bool syncing;
    private bool disposed;

    public Bindings(Gtk.Widget owner)
    {
        owner.OnDestroy += OwnerDestroyed;
        handles.Add(new Unsubscribe(() => owner.OnDestroy -= OwnerDestroyed));
    }

    public Bindings()
    {
    }

    public static int MainThreadId { get; set; }

    public void On(INotifyPropertyChanged source, string name, Action apply) => On(source, [name], apply);

    public void On(INotifyPropertyChanged source, string[] names, Action apply)
    {
        apply();
        void Changed(object? sender, PropertyChangedEventArgs args)
        {
            AssertMainThread();
            if (disposed) return;
            if (string.IsNullOrEmpty(args.PropertyName) || names.Contains(args.PropertyName))
            {
                apply();
            }
        }

        source.PropertyChanged += Changed;
        Add(new Unsubscribe(() => source.PropertyChanged -= Changed));
    }

    public void OnAny(INotifyPropertyChanged source, Action changed)
    {
        void Changed(object? sender, PropertyChangedEventArgs args)
        {
            AssertMainThread();
            if (!disposed)
            {
                changed();
            }
        }

        source.PropertyChanged += Changed;
        Add(new Unsubscribe(() => source.PropertyChanged -= Changed));
    }

    public void Text(Gtk.Label label, INotifyPropertyChanged source, string property, Func<string?> get) =>
        On(source, property, () => label.SetText(get() ?? string.Empty));

    public void Visible(Gtk.Widget widget, INotifyPropertyChanged source, string property, Func<bool> get) =>
        On(source, property, () => widget.SetVisible(get()));

    public void Sensitive(Gtk.Widget widget, INotifyPropertyChanged source, string property, Func<bool> get) =>
        On(source, property, () => widget.SetSensitive(get()));

    public void Tooltip(Gtk.Widget widget, INotifyPropertyChanged source, string property, Func<string?> get) =>
        On(source, property, () => widget.SetTooltipText(get() is { Length: > 0 } text ? text : null));

    public void CssClass(Gtk.Widget widget, string cssClass, INotifyPropertyChanged source, string property, Func<bool> on) =>
        On(source, property, () =>
        {
            if (on())
            {
                widget.AddCssClass(cssClass);
            }
            else
            {
                widget.RemoveCssClass(cssClass);
            }
        });

    public void Revealed(Gtk.Revealer revealer, INotifyPropertyChanged source, string property, Func<bool> get) =>
        On(source, property, () => revealer.SetRevealChild(get()));

    public void Command(Gtk.Button button, ICommand command, Func<object?>? argument = null, Func<bool>? extra = null, INotifyPropertyChanged? extraSource = null, string[]? extraNames = null)
    {
        Enabling(command, argument, extra, extraSource, extraNames, button.SetSensitive);
        Clicked(button, () => Execute(command, argument, extra));
    }

    public void Enabled(Gtk.Widget widget, ICommand command, Func<bool>? extra = null, INotifyPropertyChanged? extraSource = null, string[]? extraNames = null) =>
        Enabling(command, null, extra, extraSource, extraNames, widget.SetSensitive);

    public void Clicked(Gtk.Button button, Action clicked)
    {
        var relay = Relay(clicked);
        void Handler(Gtk.Button sender, EventArgs args) => relay();
        button.OnClicked += Handler;
        Add(new Unsubscribe(() => button.OnClicked -= Handler));
    }

    public void Activated(Gio.SimpleAction action, Action<GLib.Variant?> activated) =>
        Signal<Gio.SimpleAction, Gio.SimpleAction.ActivateSignalArgs>(handler => action.OnActivate += handler, handler => action.OnActivate -= handler, (_, args) => activated(args.Parameter));

    public void Action(Gio.SimpleAction action, ICommand command, Func<object?>? argument = null, Func<bool>? extra = null, INotifyPropertyChanged? extraSource = null, string[]? extraNames = null)
    {
        Enabling(command, argument, extra, extraSource, extraNames, action.SetEnabled);
        Activated(action, _ => Execute(command, argument));
    }

    public void Action(Gio.SimpleAction action, ICommand command, Func<GLib.Variant?, object?> target)
    {
        Enabling(command, null, null, null, null, action.SetEnabled);
        Activated(action, parameter =>
        {
            if (target(parameter) is { } value && command.CanExecute(value))
            {
                command.Execute(value);
            }
        });
    }

    public void Notify(GObject.Object target, string property, Action changed)
    {
        var relay = Relay(changed);
        void Changed(GObject.Object sender, GObject.Object.NotifySignalArgs args)
        {
            if (!disposed && args.Pspec.GetName() == property)
            {
                relay();
            }
        }

        target.OnNotify += Changed;
        Add(new Unsubscribe(() => target.OnNotify -= Changed));
    }

    public void Signal<TSender>(Action<GObject.SignalHandler<TSender>> connect, Action<GObject.SignalHandler<TSender>> disconnect, GObject.SignalHandler<TSender> handler)
        where TSender : GObject.NativeObject
    {
        var relay = new SignalRelay<TSender>(handler);
        GObject.SignalHandler<TSender> registered = relay.Invoke;
        connect(registered);
        Add(new Unsubscribe(() =>
        {
            disconnect(registered);
            relay.Clear();
        }));
    }

    public void Signal<TSender, TArgs, TReturn>(Action<GObject.ReturningSignalHandler<TSender, TArgs, TReturn>> connect, Action<GObject.ReturningSignalHandler<TSender, TArgs, TReturn>> disconnect, GObject.ReturningSignalHandler<TSender, TArgs, TReturn> handler, TReturn unhandled)
        where TSender : GObject.NativeObject
        where TArgs : GObject.SignalArgs
    {
        var relay = new ReturningSignalRelay<TSender, TArgs, TReturn>(handler, unhandled);
        GObject.ReturningSignalHandler<TSender, TArgs, TReturn> registered = relay.Invoke;
        connect(registered);
        Add(new Unsubscribe(() =>
        {
            disconnect(registered);
            relay.Clear();
        }));
    }

    public void Signal<TSender, TArgs>(Action<GObject.SignalHandler<TSender, TArgs>> connect, Action<GObject.SignalHandler<TSender, TArgs>> disconnect, GObject.SignalHandler<TSender, TArgs> handler)
        where TSender : GObject.NativeObject
        where TArgs : GObject.SignalArgs
    {
        var relay = new SignalRelay<TSender, TArgs>(handler);
        GObject.SignalHandler<TSender, TArgs> registered = relay.Invoke;
        connect(registered);
        Add(new Unsubscribe(() =>
        {
            disconnect(registered);
            relay.Clear();
        }));
    }

    // GirCore keeps a disconnected handler in its sender's closure cache, so a handler must stop reaching its target once the bag is disposed.
    public Action Relay(Action action)
    {
        Action? target = action;
        OnDispose(() => target = null);
        return () => target?.Invoke();
    }

    public void Connect<T>(T sender, Action<T, Action> connect, Action handler) => connect(sender, Relay(handler));

    public void Running(Gtk.Widget spinner, IAsyncRelayCommand command) =>
        On(command, nameof(IAsyncRelayCommand.IsRunning), () => spinner.SetVisible(command.IsRunning));

    public void Switch(Adw.SwitchRow row, INotifyPropertyChanged source, string property, Func<bool> get, Action<bool> set) =>
        TwoWay(row.GetActive, row.SetActive, edited => Notify(row, "active", edited), source, [property], get, set);

    public void Check(Gtk.CheckButton button, INotifyPropertyChanged source, string property, Func<bool> get, Action<bool> set) =>
        TwoWay(button.GetActive, button.SetActive, edited => Notify(button, "active", edited), source, [property], get, set);

    public void Entry(Gtk.Editable editable, INotifyPropertyChanged source, string property, Func<string> get, Action<string> set) =>
        TwoWay(() => editable.GetText(), editable.SetText, edited => Notify((GObject.Object)editable, "text", edited), source, [property], get, set);

    public void Buffer(Gtk.TextBuffer buffer, INotifyPropertyChanged source, string property, Func<string> get, Action<string> set) =>
        TwoWay(() => buffer.Text ?? string.Empty, text => buffer.SetText(text, -1), edited => Notify(buffer, "text", edited), source, [property], get, set);

    public void Selected(Adw.ComboRow row, INotifyPropertyChanged source, string property, Func<int> get, Action<int> set) =>
        TwoWay(() => Index(row.GetSelected()), index => row.SetSelected(Position(index)), edited => Notify(row, "selected", edited), source, [property], get, set, reapplyAlways: true);

    public void Selected(Gtk.DropDown dropDown, INotifyPropertyChanged source, string property, Func<int> get, Action<int> set) =>
        TwoWay(() => Index(dropDown.GetSelected()), index => dropDown.SetSelected(Position(index)), edited => Notify(dropDown, "selected", edited), source, [property], get, set, reapplyAlways: true);

    public void Strings(Gtk.StringList list, INotifyPropertyChanged source, string property, Func<IReadOnlyList<string>> get) =>
        Guarded(source, [property], () => list.Splice(0, list.GetNItems(), [.. get()]));

    public void OnDispose(Action release) => Add(new Unsubscribe(release));

    public void WhileMapped(Gtk.Widget widget, Func<IDisposable> hold)
    {
        IDisposable? held = null;
        void Release()
        {
            held?.Dispose();
            held = null;
        }

        Signal<Gtk.Widget>(handler => widget.OnMap += handler, handler => widget.OnMap -= handler, (_, _) => held ??= hold());
        Signal<Gtk.Widget>(handler => widget.OnUnmap += handler, handler => widget.OnUnmap -= handler, (_, _) => Release());
        if (widget.GetMapped()) held ??= hold();
        OnDispose(Release);
    }

    public void Add(IDisposable handle)
    {
        if (disposed)
        {
            handle.Dispose();
            return;
        }

        handles.Add(handle);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        foreach (var handle in handles)
        {
            handle.Dispose();
        }

        handles.Clear();
    }

    internal void Guarded(INotifyPropertyChanged source, string[] names, Action apply) => On(source, names, () => WhileSyncing(apply));

    internal void TwoWay<T>(Func<T> shown, Action<T> show, Action<Action> onEdited, INotifyPropertyChanged source, string[] names, Func<T> get, Action<T> set, bool reapplyAlways = false)
    {
        void Apply(T value)
        {
            if (!reapplyAlways && EqualityComparer<T>.Default.Equals(shown(), value)) return;
            WhileSyncing(() => show(value));
        }

        On(source, names, () => Apply(get()));
        onEdited(() =>
        {
            if (syncing || disposed || EqualityComparer<T>.Default.Equals(shown(), get())) return;
            set(shown());
            var stored = get();
            if (!EqualityComparer<T>.Default.Equals(shown(), stored))
            {
                WhileSyncing(() => show(stored));
            }
        });
    }

    internal static int Index(uint position) => position == Gtk.Constants.INVALID_LIST_POSITION ? -1 : (int)position;

    internal static uint Position(int index) => index < 0 ? Gtk.Constants.INVALID_LIST_POSITION : (uint)index;

    private void WhileSyncing(Action apply)
    {
        var outer = syncing;
        syncing = true;
        try
        {
            apply();
        }
        finally
        {
            syncing = outer;
        }
    }

    private void Enabling(ICommand command, Func<object?>? argument, Func<bool>? extra, INotifyPropertyChanged? extraSource, string[]? extraNames, Action<bool> apply)
    {
        void Refresh()
        {
            if (!disposed)
            {
                apply(command.CanExecute(argument?.Invoke()) && (extra?.Invoke() ?? true));
            }
        }

        void CanExecuteChanged(object? sender, EventArgs args) => Refresh();
        command.CanExecuteChanged += CanExecuteChanged;
        Add(new Unsubscribe(() => command.CanExecuteChanged -= CanExecuteChanged));
        if (extraSource is not null && extraNames is not null)
        {
            On(extraSource, extraNames, Refresh);
        }
        else
        {
            Refresh();
        }
    }

    private static void Execute(ICommand command, Func<object?>? argument, Func<bool>? extra = null)
    {
        var value = argument?.Invoke();
        if (command.CanExecute(value) && (extra?.Invoke() ?? true))
        {
            command.Execute(value);
        }
    }

    private void OwnerDestroyed(Gtk.Widget sender, EventArgs args) => Dispose();

    [System.Diagnostics.Conditional("DEBUG")]
    private static void AssertMainThread() => System.Diagnostics.Debug.Assert(MainThreadId == 0 || Environment.CurrentManagedThreadId == MainThreadId, "Bindings run on the GLib main thread");

    private sealed class Unsubscribe(Action release) : IDisposable
    {
        public void Dispose() => release();
    }

    private sealed class SignalRelay<TSender>(GObject.SignalHandler<TSender> handler)
        where TSender : GObject.NativeObject
    {
        private GObject.SignalHandler<TSender>? handler = handler;

        public void Invoke(TSender sender, EventArgs args) => handler?.Invoke(sender, args);

        public void Clear() => handler = null;
    }

    private sealed class SignalRelay<TSender, TArgs>(GObject.SignalHandler<TSender, TArgs> handler)
        where TSender : GObject.NativeObject
        where TArgs : GObject.SignalArgs
    {
        private GObject.SignalHandler<TSender, TArgs>? handler = handler;

        public void Invoke(TSender sender, TArgs args) => handler?.Invoke(sender, args);

        public void Clear() => handler = null;
    }

    private sealed class ReturningSignalRelay<TSender, TArgs, TReturn>(GObject.ReturningSignalHandler<TSender, TArgs, TReturn> handler, TReturn unhandled)
        where TSender : GObject.NativeObject
        where TArgs : GObject.SignalArgs
    {
        private GObject.ReturningSignalHandler<TSender, TArgs, TReturn>? handler = handler;

        public TReturn Invoke(TSender sender, TArgs args) => handler is { } live ? live(sender, args) : unhandled;

        public void Clear() => handler = null;
    }
}
