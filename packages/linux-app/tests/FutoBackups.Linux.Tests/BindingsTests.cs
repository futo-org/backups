using System.ComponentModel;
using System.Runtime.CompilerServices;

using FutoBackups.Linux.Binding;

namespace FutoBackups.Linux.Tests;

public sealed class BindingsTests
{
    [Fact]
    public void ABindingAppliesTheCurrentValueAtOnceAndOnEveryChangeOfItsProperty()
    {
        var source = new Source { Count = 3 };
        var applied = new List<int>();
        using var bindings = new Bindings();

        bindings.On(source, nameof(Source.Count), () => applied.Add(source.Count));
        source.Count = 4;
        source.Raise(nameof(Source.Name));
        source.Raise(null);
        source.Raise(string.Empty);

        Assert.Equal([3, 4, 4, 4], applied);
    }

    [Fact]
    public void ADisposedBagStopsListening()
    {
        var source = new Source();
        var applied = 0;
        var bindings = new Bindings();
        bindings.On(source, nameof(Source.Count), () => applied++);

        bindings.Dispose();
        source.Count = 9;

        Assert.Equal(1, applied);
        Assert.Equal(0, source.Subscribers);
    }

    [Fact]
    public void ARelayStopsCallingItsTargetOnceTheBagIsDisposed()
    {
        var calls = 0;
        var bindings = new Bindings();
        var relay = bindings.Relay(() => calls++);

        relay();
        bindings.Dispose();
        relay();

        Assert.Equal(1, calls);
    }

    [Fact]
    public void ADisposedBagLetsGoOfWhatItsSignalHandlersReachedWhileTheSenderLivesOn()
    {
        var sender = Gio.SimpleAction.New("probe", null);
        var bindings = new Bindings();
        var reached = Subscribe(bindings, sender);

        bindings.Dispose();
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();

        Assert.False(reached.IsAlive);
        GC.KeepAlive(sender);
    }

    [Fact]
    public void ShowingAViewModelValueDoesNotEchoBackIntoTheViewModel()
    {
        var source = new Source { Name = "first" };
        var widget = new Widget<string>(string.Empty);
        var writes = new List<string>();
        using var bindings = new Bindings();

        bindings.TwoWay(widget.Get, widget.Show, widget.OnEdited, source, [nameof(Source.Name)], () => source.Name, value => writes.Add(value));
        source.Name = "second";

        Assert.Equal("second", widget.Value);
        Assert.Empty(writes);
    }

    [Fact]
    public void AnEditIsWrittenToTheViewModel()
    {
        var source = new Source { Name = "first" };
        var widget = new Widget<string>(string.Empty);
        using var bindings = new Bindings();
        bindings.TwoWay(widget.Get, widget.Show, widget.OnEdited, source, [nameof(Source.Name)], () => source.Name, value => source.Name = value);

        widget.Edit("typed");

        Assert.Equal("typed", source.Name);
        Assert.Equal("typed", widget.Value);
    }

    [Fact]
    public void ARejectedEditIsUndoneByReadingTheViewModelBack()
    {
        var source = new Source { Enabled = false };
        var widget = new Widget<bool>(false);
        using var bindings = new Bindings();
        bindings.TwoWay(widget.Get, widget.Show, widget.OnEdited, source, [nameof(Source.Enabled)], () => source.Enabled, _ => { });

        widget.Edit(true);

        Assert.False(widget.Value);
        Assert.Equal(1, widget.Shows);
    }

    [Fact]
    public void NoSelectionBecomesMinusOneAndTheViewModelsChoiceComesBack()
    {
        var source = new Source { Index = 2 };
        var widget = new Widget<int>(0);
        var written = new List<int>();
        using var bindings = new Bindings();
        bindings.TwoWay(widget.Get, widget.Show, widget.OnEdited, source, [nameof(Source.Index)], () => source.Index, value =>
        {
            written.Add(value);
            if (value >= 0) source.Index = value;
        }, reapplyAlways: true);

        widget.Edit(Bindings.Index(Gtk.Constants.INVALID_LIST_POSITION));

        Assert.Equal([-1], written);
        Assert.Equal(2, widget.Value);
        Assert.Equal(-1, Bindings.Index(Gtk.Constants.INVALID_LIST_POSITION));
        Assert.Equal(Gtk.Constants.INVALID_LIST_POSITION, Bindings.Position(-1));
        Assert.Equal(3u, Bindings.Position(3));
    }

    [Fact]
    public void AnIndexIsShownAgainEvenWhenItDidNotChange()
    {
        var source = new Source { Index = 1 };
        var widget = new Widget<int>(1);
        using var bindings = new Bindings();
        bindings.TwoWay(widget.Get, widget.Show, widget.OnEdited, source, [nameof(Source.Index)], () => source.Index, value => source.Index = value, reapplyAlways: true);

        source.Raise(nameof(Source.Index));

        Assert.Equal(2, widget.Shows);
    }

    [Fact]
    public void AShownValueTheWidgetReportsAgainLaterIsNotWrittenBack()
    {
        var source = new Source { Index = 5 };
        var combo = new Widget<int>(5);
        var writes = new List<int>();
        using var bindings = new Bindings();
        bindings.TwoWay(combo.Get, combo.Show, combo.OnEdited, source, [nameof(Source.Index)], () => source.Index, writes.Add, reapplyAlways: true);

        combo.Edit(0);
        combo.Notify();

        Assert.Equal([0], writes);
        Assert.Equal(5, combo.Value);
    }

    [Fact]
    public void ReplacingTheLabelsBeforeTheIndexNeverWritesTheIndexBack()
    {
        var source = new Source { Labels = ["One", "Two"], Index = 1 };
        var combo = new Widget<int>(0);
        var labels = new List<string>();
        var writes = new List<int>();
        using var bindings = new Bindings();
        bindings.Guarded(source, [nameof(Source.Labels)], () =>
        {
            labels.Clear();
            labels.AddRange(source.Labels);
            combo.Edit(-1);
        });
        bindings.TwoWay(combo.Get, combo.Show, combo.OnEdited, source, [nameof(Source.Index)], () => source.Index, writes.Add, reapplyAlways: true);

        source.Labels = ["Uno", "Dos", "Tres"];
        source.Index = 2;

        Assert.Equal(["Uno", "Dos", "Tres"], labels);
        Assert.Equal(2, combo.Value);
        Assert.Empty(writes);
    }

    [Fact]
    public void ADisposedBagLetsGoOfWhatItsSignalHandlersReachedWhileTheEmitterLives()
    {
        var action = Gio.SimpleAction.New("go", null);

        var reached = SubscribeAndDispose(action);
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();

        Assert.False(reached.IsAlive);
        GC.KeepAlive(action);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static WeakReference Subscribe(Bindings bindings, Gio.SimpleAction sender)
    {
        var heard = new List<bool>();
        bindings.Notify(sender, "enabled", () => heard.Add(sender.GetEnabled()));
        sender.SetEnabled(false);
        Assert.Equal([false], heard);
        return new WeakReference(heard);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static WeakReference SubscribeAndDispose(Gio.SimpleAction action)
    {
        var reached = new object();
        var bindings = new Bindings();
        bindings.Notify(action, "enabled", () => GC.KeepAlive(reached));
        bindings.Activated(action, _ => GC.KeepAlive(reached));
        bindings.Signal<Gio.SimpleAction, Gio.SimpleAction.ActivateSignalArgs>(handler => action.OnActivate += handler, handler => action.OnActivate -= handler, (_, _) => GC.KeepAlive(reached));
        bindings.Dispose();
        return new WeakReference(reached);
    }

    private sealed class Source : INotifyPropertyChanged
    {
        private PropertyChangedEventHandler? changed;

        public event PropertyChangedEventHandler? PropertyChanged
        {
            add
            {
                changed += value;
                Subscribers++;
            }

            remove
            {
                changed -= value;
                Subscribers--;
            }
        }

        public int Subscribers { get; private set; }

        public int Count
        {
            get;
            set
            {
                field = value;
                Raise(nameof(Count));
            }
        }

        public string Name
        {
            get;
            set
            {
                field = value;
                Raise(nameof(Name));
            }
        } = string.Empty;

        public bool Enabled { get; set; }

        public int Index
        {
            get;
            set
            {
                field = value;
                Raise(nameof(Index));
            }
        }

        public IReadOnlyList<string> Labels
        {
            get;
            set
            {
                field = value;
                Raise(nameof(Labels));
            }
        } = [];

        public void Raise(string? name) => changed?.Invoke(this, new PropertyChangedEventArgs(name));
    }

    private sealed class Widget<T>(T initial)
    {
        private readonly List<Action> edited = [];

        public T Value { get; private set; } = initial;

        public int Shows { get; private set; }

        public T Get() => Value;

        public void Show(T value)
        {
            Shows++;
            Set(value);
        }

        public void OnEdited(Action handler) => edited.Add(handler);

        public void Edit(T value) => Set(value);

        public void Notify()
        {
            foreach (var handler in edited)
            {
                handler();
            }
        }

        private void Set(T value)
        {
            Value = value;
            Notify();
        }
    }
}
