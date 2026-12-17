using CommunityToolkit.Mvvm.Input;

using FutoBackups.Core;
using FutoBackups.Core.Models;
using FutoBackups.Core.State;
using FutoBackups.Linux.Binding;
using FutoBackups.Presentation.Mock;

namespace FutoBackups.Linux.Tests;

[CollectionDefinition(nameof(MainLoop), DisableParallelization = true)]
public sealed class MainLoop;

[Collection(nameof(MainLoop))]
public sealed class GuardTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory("futo-guard-").FullName;
    private readonly string previousCrashLog = Guard.CrashLog;
    private readonly List<GLib.Source> sources = [];

    public GuardTests()
    {
        GLib.Module.Initialize();
        Gio.Module.Initialize();
        Guard.CrashLog = Path.Combine(directory, "state", "crash.log");
    }

    public void Dispose()
    {
        foreach (var source in sources)
        {
            source.Destroy();
        }

        var main = GLib.MainContext.Default();
        while (main.Pending())
        {
            main.Iteration(false);
        }

        Guard.Detach();
        GLib.UnhandledException.SetHandler(null);
        Guard.CrashLog = previousCrashLog;
        Directory.Delete(directory, true);
    }

    [Fact]
    public void AThrowingSourceIsRemovedAndTheLoopKeepsRunning()
    {
        var runs = 0;
        GLib.Source? source = null;
        var model = RunLoop(_ => source = Idle(Guard.Source(() =>
        {
            runs++;
            throw new InvalidOperationException("source failure");
        })));

        Assert.Equal(1, runs);
        Assert.True(source!.IsDestroyed());
        Assert.Contains("source failure", model.LastError);
        Assert.Contains("source failure", File.ReadAllText(Guard.CrashLog));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(Path.GetDirectoryName(Guard.CrashLog)!));
    }

    [Fact]
    public void AFailingSchedulerSourceStaysInstalled()
    {
        var runs = 0;
        GLib.Source? source = null;
        var model = RunLoop(_ => source = Timeout(10, Guard.Source(() => ++runs > 0 ? throw new InvalidOperationException("tick failure") : true, keepAfterError: true)), 300);

        Assert.True(runs > 1);
        Assert.False(source!.IsDestroyed());
        Assert.Contains("tick failure", model.LastError);
    }

    [Fact]
    public void AnExceptionInASignalHandlerSetsTheErrorAndTheAppKeepsRunning()
    {
        var model = RunLoop(_ =>
        {
            var action = Gio.SimpleAction.New("explode", null);
            action.OnActivate += (_, _) => throw new InvalidOperationException("signal failure");
            action.Activate(null);
        });

        Assert.Contains("signal failure", model.LastError);
    }

    [Fact]
    public void AnExceptionInAnAsyncCommandSetsTheErrorAndTheAppKeepsRunning()
    {
        var model = RunLoop(_ =>
        {
            var command = new AsyncRelayCommand(async () =>
            {
                await Task.Yield();
                throw new InvalidOperationException("command failure");
            });
            command.Execute(null);
        });

        Assert.Contains("command failure", model.LastError);
    }

    [Fact]
    public void AFaultedTaskIsReportedOnTheMainLoop()
    {
        var loopThread = 0;
        var reportThread = 0;
        var failure = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var model = RunLoop(attached =>
        {
            loopThread = Environment.CurrentManagedThreadId;
            attached.PropertyChanged += (_, args) =>
            {
                if (args.PropertyName == nameof(AppModel.LastError) && attached.LastError?.Contains("task failure", StringComparison.Ordinal) == true) reportThread = Environment.CurrentManagedThreadId;
            };
            _ = Guard.Task(failure.Task);
            failure.SetException(new InvalidOperationException("task failure"));
        });

        Assert.Contains("task failure", model.LastError);
        Assert.NotEqual(0, loopThread);
        Assert.Equal(loopThread, reportThread);
    }

    private AppModel RunLoop(Action<AppModel> start, uint milliseconds = 500)
    {
        var loop = GLib.MainLoop.New(null, false);
        AppModel? model = null;
        GLib.UnhandledException.SetHandler(error => Guard.OnUnhandled(error, "ui"));
        Idle(() =>
        {
            model = MockServices.Model(new TestPlatform(directory, SynchronizationContext.Current!));
            Guard.Attach(model, SynchronizationContext.Current!);
            start(model);
            return false;
        });
        Timeout(milliseconds, () =>
        {
            loop.Quit();
            return false;
        });
        loop.RunWithSynchronizationContext();
        return model!;
    }

    private GLib.Source Idle(GLib.SourceFunc callback) => Install(GLib.Functions.IdleSourceNew(), callback);

    private GLib.Source Timeout(uint milliseconds, GLib.SourceFunc callback) => Install(GLib.Functions.TimeoutSourceNew(milliseconds), callback);

    private GLib.Source Install(GLib.Source source, GLib.SourceFunc callback)
    {
        source.SetPriority(GLib.Constants.PRIORITY_DEFAULT);
        source.SetCallback(callback);
        source.Attach(GLib.MainContext.Default());
        sources.Add(source);
        return source;
    }

    private sealed class TestPlatform(string home, SynchronizationContext main) : IPlatform
    {
        public DesktopPlatform Desktop => DesktopPlatform.Linux;

        public string ComputerName => "test-computer";

        public string Home => home;

        public string AppVersion => "0.0.0";

        public bool AllowsServerSelection => false;

        public bool LaunchAtLogin { get; set; }

        public event Action? MachineChanged
        {
            add { }
            remove { }
        }

        public void Post(Action action) => main.Post(_ => action(), null);

        public Task OpenAsync(Uri url) => Task.CompletedTask;

        public void ShowFailureNotification(FailureNotice notice)
        {
        }

        public void WithdrawFailureNotifications()
        {
        }

        public Task<OwnerCheck> ConfirmOwnerAsync(string message) => Task.FromResult(OwnerCheck.Confirmed);

        public MachineState Machine() => new(true, true, OnMeteredConnection: false, false, []);

        public IDisposable KeepAwake() => new MemoryStream();
    }
}
