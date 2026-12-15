using System.Collections.Concurrent;
using System.Xml;
using System.Xml.Linq;

using FutoBackups.Linux.Platform.Tray;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Tests;

public sealed class StatusNotifierTrayTests
{
    private const string WatcherName = "org.kde.StatusNotifierWatcher";
    private const string ItemInterface = "org.kde.StatusNotifierItem";
    private const string MenuInterface = "com.canonical.dbusmenu";
    private const string PropertiesInterface = "org.freedesktop.DBus.Properties";
    private const string UnknownInterface = "org.freedesktop.DBus.Error.UnknownInterface";
    private const string UnknownProperty = "org.freedesktop.DBus.Error.UnknownProperty";
    private const string InvalidArgs = "org.freedesktop.DBus.Error.InvalidArgs";
    private const string UnknownMethod = "org.freedesktop.DBus.Error.UnknownMethod";

    private static readonly string Service = $"org.kde.StatusNotifierItem-{Environment.ProcessId}-1";
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan ShortRegistrationWait = TimeSpan.FromMilliseconds(50);
    private static readonly string[] FullMenu = ["1 label=Your files are protected enabled=False", "2 type=separator", "3 label=Back Up Now enabled=True", "4 label=Quit FUTO Backups enabled=True"];

    private static readonly TrayState Idle = new("futo-backups-protected-symbolic", "FUTO Backups", "Your files are protected", TrayStatus.Active,
    [
        new TrayMenuItem(1, "Your files are protected", Enabled: false),
        TrayMenuItem.Separator(2),
        new TrayMenuItem(3, "Back Up Now"),
        new TrayMenuItem(4, "Quit FUTO Backups"),
    ]);

    public static TheoryData<int, int, string[], string, string[]> PartialLayouts => new()
    {
        { 0, 0, [], "0 children-display=submenu", [] },
        { 0, 1, [], "0 children-display=submenu", FullMenu },
        { 0, -1, ["label"], "0", ["1 label=Your files are protected", "2", "3 label=Back Up Now", "4 label=Quit FUTO Backups"] },
        { 3, -1, [], "3 label=Back Up Now enabled=True", [] },
        { 2, 1, [], "2 type=separator", [] },
    };

    public static TheoryData<int[], string[], string[]> GroupProperties => new()
    {
        { [1, 3], [], ["1 label=Your files are protected enabled=False", "3 label=Back Up Now enabled=True"] },
        { [1], ["label"], ["1 label=Your files are protected"] },
        { [2], [], ["2 type=separator"] },
        { [0, 3], [], ["0 children-display=submenu", "3 label=Back Up Now enabled=True"] },
    };

    public static TheoryData<int, string, string> SingleProperties => new()
    {
        { 0, "children-display", "0 children-display=submenu" },
        { 1, "label", "1 label=Your files are protected" },
        { 1, "enabled", "1 enabled=False" },
        { 2, "type", "2 type=separator" },
        { 3, "enabled", "3 enabled=True" },
    };

    public static TheoryData<int[], int[], int[]> EventGroups => new()
    {
        { [1, 3, 99], [3], [99] },
        { [0], [], [] },
        { [4, 3], [4, 3], [] },
    };

    public static TheoryData<int[], int[]> AboutToShowGroups => new()
    {
        { [1, 3, 99], [99] },
        { [0, 4], [] },
        { [98, 2, 99], [98, 99] },
        { [], [] },
    };

    [Fact]
    public async Task TheTrayRegistersWithTheTrayHost()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var host = await bus.ConnectAsync();
        var watcher = await FakeWatcher.ServeAsync(host);
        using var app = await bus.ConnectAsync();

        await using var tray = await StartTrayAsync(app);

        Assert.True(tray.IsRegistered);
        Assert.Equal(Service, Assert.Single(watcher.Registered));
    }

    [Fact]
    public async Task RegistrationIsSentToTheWatchersUniqueName()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var host = await bus.ConnectAsync();
        var watcher = await FakeWatcher.ServeAsync(host);
        using var app = await bus.ConnectAsync();

        await using var tray = await StartTrayAsync(app);

        Assert.Equal(host.UniqueName, Assert.Single(watcher.Destinations));
    }

    [Fact]
    public async Task WithoutATrayHostItStaysUnregisteredUntilOneAppears()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        var registeredBefore = tray.IsRegistered;
        var changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        tray.RegistrationChanged += () => changed.TrySetResult();

        using var host = await bus.ConnectAsync();
        var watcher = await FakeWatcher.ServeAsync(host);
        await changed.Task.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);

        Assert.False(registeredBefore);
        Assert.True(tray.IsRegistered);
        Assert.Single(watcher.Registered);
    }

    [Fact]
    public async Task AWatcherThatLeavesBeforeAnsweringLeavesTheTrayUnregistered()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var host = await bus.ConnectAsync();
        await FakeWatcher.ServeAsync(host, new WatcherOptions(LeavesFirst: true));
        using var app = await bus.ConnectAsync();

        await using var tray = await StartTrayAsync(app);
        await app.ListServicesAsync();

        Assert.False(tray.IsRegistered);
    }

    [Fact]
    public async Task ALateFailureFromAReplacedWatcherKeepsTheTrayRegistered()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        var changes = new ConcurrentQueue<bool>();
        var registered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        tray.RegistrationChanged += () =>
        {
            changes.Enqueue(tray.IsRegistered);
            if (tray.IsRegistered)
            {
                registered.TrySetResult();
            }
        };
        using var leaving = await bus.ConnectAsync();
        await using var replaced = await FakeWatcher.ServeAsync(leaving, new WatcherOptions(RequestNameOptions.AllowReplacement, Holds: true, Refuses: true));
        await replaced.Received.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        using var arriving = await bus.ConnectAsync();
        await FakeWatcher.ServeAsync(arriving, new WatcherOptions(RequestNameOptions.ReplaceExisting));
        await registered.Task.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);

        replaced.Answer();
        await replaced.Answered.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        await app.ListServicesAsync();

        Assert.True(tray.IsRegistered);
        Assert.Equal([true], changes);
    }

    [Fact]
    public async Task AWatcherThatNeverAnswersHoldsUpNeitherStartupNorItsReplacement()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var silent = await bus.ConnectAsync();
        await using var stuck = await FakeWatcher.ServeAsync(silent, new WatcherOptions(RequestNameOptions.AllowReplacement, Holds: true));
        using var app = await bus.ConnectAsync();
        var starting = StartTrayAsync(app, registrationWait: ShortRegistrationWait);
        await stuck.Received.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);

        await using var tray = await starting.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        Assert.False(tray.IsRegistered);

        using var arriving = await bus.ConnectAsync();
        var replacement = await FakeWatcher.ServeAsync(arriving, new WatcherOptions(RequestNameOptions.ReplaceExisting));
        await WaitUntilRegisteredAsync(tray);

        Assert.Equal(Service, Assert.Single(replacement.Registered));
        Assert.Equal(arriving.UniqueName, Assert.Single(replacement.Destinations));
    }

    [Fact]
    public async Task AWatcherHandedStraightToOneThatNeverAnswersLeavesTheTrayUnregistered()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var first = await bus.ConnectAsync();
        await FakeWatcher.ServeAsync(first, new WatcherOptions(RequestNameOptions.AllowReplacement));
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app, registrationWait: ShortRegistrationWait).WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        await WaitUntilRegisteredAsync(tray);
        var unregistered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        tray.RegistrationChanged += () =>
        {
            if (!tray.IsRegistered)
            {
                unregistered.TrySetResult();
            }
        };

        using var silent = await bus.ConnectAsync();
        await using var replacement = await FakeWatcher.ServeAsync(silent, new WatcherOptions(RequestNameOptions.ReplaceExisting, Holds: true));
        await replacement.Received.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        await unregistered.Task.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);

        Assert.False(tray.IsRegistered);
    }

    [Fact]
    public async Task AWatcherThatAnswersAfterStartupStillRegistersTheTray()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var host = await bus.ConnectAsync();
        await using var watcher = await FakeWatcher.ServeAsync(host, new WatcherOptions(Holds: true));
        using var app = await bus.ConnectAsync();

        await using var tray = await StartTrayAsync(app, registrationWait: ShortRegistrationWait).WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        var registeredAtStartup = tray.IsRegistered;
        watcher.Answer();
        await WaitUntilRegisteredAsync(tray);

        Assert.False(registeredAtStartup);
        Assert.Equal(Service, Assert.Single(watcher.Registered));
    }

    [Fact]
    public async Task DisposingReleasesTheItemNameAndIgnoresALateRegistration()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        var changes = new ConcurrentQueue<bool>();
        tray.RegistrationChanged += () => changes.Enqueue(tray.IsRegistered);
        using var host = await bus.ConnectAsync();
        await using var watcher = await FakeWatcher.ServeAsync(host, new WatcherOptions(Holds: true));
        await watcher.Received.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);

        await tray.DisposeAsync();
        var services = await host.ListServicesAsync();
        watcher.Answer();
        await watcher.Answered.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        await app.ListServicesAsync();

        Assert.DoesNotContain(Service, services);
        Assert.False(tray.IsRegistered);
        Assert.Empty(changes);
    }

    [Fact]
    public async Task DisposingAfterTheConnectionClosedSucceeds()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        var app = await bus.ConnectAsync();
        var tray = await StartTrayAsync(app);

        app.Dispose();

        await tray.DisposeAsync();
    }

    [Fact]
    public async Task AStartWhoseWatcherSubscriptionIsRefusedReleasesTheNameAndCanBeRetried()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync(matchRulesPerConnection: 1);
        using var host = await bus.ConnectAsync();
        var watcher = await FakeWatcher.ServeAsync(host);
        using var app = await bus.ConnectAsync();
        var slot = await app.WatchSignalAsync(null, "/org/example/Filler", "org.example.Filler", "Filled", static (_, _) => 0, (Notification<int> _) => { }, ObserverFlags.None, false, null);

        var failure = await Assert.ThrowsAsync<DBusErrorReplyException>(() => StartTrayAsync(app));
        var services = await host.ListServicesAsync();
        var item = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, app.UniqueName!, StatusNotifierTray.ItemPath, ItemInterface));
        slot.Dispose();
        await app.ListServicesAsync();
        await using var tray = await StartTrayAsync(app);

        Assert.Equal("org.freedesktop.DBus.Error.LimitsExceeded", failure.ErrorName);
        Assert.DoesNotContain(Service, services);
        Assert.Equal(UnknownMethod, item.ErrorName);
        Assert.True(tray.IsRegistered);
        Assert.Equal([Service], watcher.Registered);
    }

    [Fact]
    public async Task AStartThatCannotTakeTheItemNameLeavesNothingExported()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var host = await bus.ConnectAsync();
        var watcher = await FakeWatcher.ServeAsync(host);
        using var squatter = await bus.ConnectAsync();
        await squatter.RequestNameAsync(Service, RequestNameOptions.None);
        using var app = await bus.ConnectAsync();

        var failure = await Assert.ThrowsAsync<DBusErrorReplyException>(() => StartTrayAsync(app));
        var item = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, app.UniqueName!, StatusNotifierTray.ItemPath, ItemInterface));
        var menu = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, app.UniqueName!, StatusNotifierTray.MenuPath, MenuInterface));

        Assert.Equal("org.freedesktop.DBus.Error.NameExists", failure.ErrorName);
        Assert.Equal(UnknownMethod, item.ErrorName);
        Assert.Equal(UnknownMethod, menu.ErrorName);
        Assert.Empty(watcher.Registered);
    }

    [Fact]
    public async Task AStartOnAConnectionThatAlreadyHoldsTheItemNameLeavesTheNameWithIt()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var host = await bus.ConnectAsync();
        using var app = await bus.ConnectAsync();
        await app.RequestNameAsync(Service, RequestNameOptions.None);

        await Assert.ThrowsAsync<InvalidOperationException>(() => StartTrayAsync(app));
        var item = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, app.UniqueName!, StatusNotifierTray.ItemPath, ItemInterface));

        Assert.Contains(Service, await host.ListServicesAsync());
        Assert.Equal(UnknownMethod, item.ErrorName);
    }

    [Fact]
    public async Task AStartThatFindsTheMenuPathTakenKeepsTheOtherHandlerAndExportsNoItem()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        app.AddMethodHandler(new SilentPath(StatusNotifierTray.MenuPath));
        using var host = await bus.ConnectAsync();

        await Assert.ThrowsAsync<InvalidOperationException>(() => StartTrayAsync(app));
        var item = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, app.UniqueName!, StatusNotifierTray.ItemPath, ItemInterface));
        var other = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, app.UniqueName!, StatusNotifierTray.MenuPath, MenuInterface));

        Assert.Equal(UnknownMethod, item.ErrorName);
        Assert.Equal("org.example.Silent", other.ErrorName);
        Assert.DoesNotContain(Service, await host.ListServicesAsync());
    }

    [Fact]
    public async Task TheMenuLayoutListsTheItemsWithSeparatorsAndDisabledRows()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var layout = await GetLayoutAsync(host);

        Assert.Equal("0 children-display=submenu", layout.Root);
        Assert.Equal(FullMenu, layout.Children);
    }

    [Theory]
    [MemberData(nameof(PartialLayouts))]
    public async Task TheLayoutStartsAtTheRequestedItemAndKeepsTheRequestedProperties(int parentId, int depth, string[] names, string root, string[] children)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var layout = await GetLayoutAsync(host, parentId, depth, names);

        Assert.Equal(root, layout.Root);
        Assert.Equal(children, layout.Children);
    }

    [Fact]
    public async Task TheLayoutOfAnUnknownItemIsAnError()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        await Assert.ThrowsAnyAsync<DBusExceptionBase>(() => GetLayoutAsync(host, 99));
    }

    [Theory]
    [MemberData(nameof(GroupProperties))]
    public async Task GroupPropertiesDescribeItemsTheWayTheLayoutDoes(int[] ids, string[] names, string[] expected)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        Assert.Equal(expected, await GetGroupPropertiesAsync(host, ids, names));
    }

    [Theory]
    [MemberData(nameof(SingleProperties))]
    public async Task ASinglePropertyIsTheOneTheLayoutReports(int id, string name, string expected)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        Assert.Equal(expected, Describe(id, new() { [name] = await GetMenuItemPropertyAsync(host, id, name) }));
    }

    [Theory]
    [InlineData(99, "label", InvalidArgs)]
    [InlineData(2, "label", UnknownProperty)]
    [InlineData(3, "type", UnknownProperty)]
    [InlineData(0, "label", UnknownProperty)]
    [InlineData(3, "visible", UnknownProperty)]
    public async Task ASinglePropertyTheItemDoesNotHaveIsAnError(int id, string name, string error)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var failure = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetMenuItemPropertyAsync(host, id, name));

        Assert.Equal(error, failure.ErrorName);
    }

    [Fact]
    public async Task TheMenuDeclaresGetPropertyWithTheArgumentsItAnswers()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var xml = await host.CallMethodAsync(Call(host, StatusNotifierTray.MenuPath, "org.freedesktop.DBus.Introspectable", "Introspect", null, null), static (message, _) => message.GetBodyReader().ReadString(), null);
        using var text = new StringReader(xml);
        using var reader = XmlReader.Create(text, new XmlReaderSettings { DtdProcessing = DtdProcessing.Ignore, XmlResolver = null });
        var method = Assert.Single(XDocument.Load(reader).Descendants("method"), method => method.Attribute("name")?.Value == "GetProperty");

        Assert.Equal(["i in", "s in", "v out"], method.Elements("arg").Select(argument => $"{argument.Attribute("type")?.Value} {argument.Attribute("direction")?.Value}"));
    }

    [Fact]
    public async Task UnderscoresInLabelsAreDoubledInEveryReply()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app, Idle with { Menu = [new TrayMenuItem(1, "a_b")] });
        using var host = await bus.ConnectAsync();

        var layout = await GetLayoutAsync(host);
        var group = await GetGroupPropertiesAsync(host, [1]);

        Assert.Equal(["1 label=a__b enabled=True"], layout.Children);
        Assert.Equal(["1 label=a__b enabled=True"], group);
        Assert.Equal("a__b", (await GetMenuItemPropertyAsync(host, 1, "label")).GetString());
    }

    [Fact]
    public async Task TheMenuReportsItsPropertiesInOneCall()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var properties = await GetAllAsync(host, StatusNotifierTray.MenuPath, MenuInterface);

        Assert.Equal(3u, properties["Version"].GetUInt32());
        Assert.Equal("ltr", properties["TextDirection"].GetString());
        Assert.Equal("normal", properties["Status"].GetString());
    }

    [Theory]
    [InlineData(StatusNotifierTray.ItemPath)]
    [InlineData(StatusNotifierTray.MenuPath)]
    public async Task GetAllForAnInterfaceWithoutPropertiesIsEmpty(string path)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        Assert.Empty(await GetAllAsync(host, path, "org.freedesktop.DBus.Introspectable"));
    }

    [Theory]
    [InlineData(StatusNotifierTray.ItemPath, ItemInterface, "IconPixmap", UnknownProperty)]
    [InlineData(StatusNotifierTray.ItemPath, "org.freedesktop.DBus.Introspectable", "IconName", UnknownProperty)]
    [InlineData(StatusNotifierTray.ItemPath, "org.example.Other", "IconName", UnknownInterface)]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "IconName", UnknownProperty)]
    [InlineData(StatusNotifierTray.MenuPath, ItemInterface, "Version", UnknownInterface)]
    public async Task AskingForAPropertyTheTrayDoesNotHaveIsAnError(string path, string @interface, string name, string error)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var failure = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetPropertyAsync(host, path, @interface, name));

        Assert.Equal(error, failure.ErrorName);
    }

    [Theory]
    [InlineData(StatusNotifierTray.ItemPath, MenuInterface)]
    [InlineData(StatusNotifierTray.ItemPath, "org.example.Other")]
    [InlineData(StatusNotifierTray.MenuPath, ItemInterface)]
    public async Task AskingForAllPropertiesOfAnInterfaceTheTrayDoesNotHaveIsAnError(string path, string @interface)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var failure = await Assert.ThrowsAsync<DBusErrorReplyException>(() => GetAllAsync(host, path, @interface));

        Assert.Equal(UnknownInterface, failure.ErrorName);
    }

    [Fact]
    public async Task APropertyAskedForWithoutAnInterfaceIsFoundByName()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        Assert.Equal(Idle.IconName, (await GetPropertyAsync(host, StatusNotifierTray.ItemPath, string.Empty, "IconName")).GetString());
        Assert.Equal(3u, (await GetPropertyAsync(host, StatusNotifierTray.MenuPath, string.Empty, "Version")).GetUInt32());
    }

    [Theory]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "GetLayout")]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "GetGroupProperties")]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "GetProperty")]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "Event")]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "EventGroup")]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "AboutToShow")]
    [InlineData(StatusNotifierTray.MenuPath, MenuInterface, "AboutToShowGroup")]
    [InlineData(StatusNotifierTray.MenuPath, PropertiesInterface, "Get")]
    [InlineData(StatusNotifierTray.ItemPath, PropertiesInterface, "GetAll")]
    public async Task ACallWithoutItsArgumentsIsRejectedAndTheTrayKeepsAnswering(string path, string @interface, string member)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        await Assert.ThrowsAnyAsync<DBusExceptionBase>(() => host.CallMethodAsync(Call(host, path, @interface, member, null, null)));

        Assert.Equal(FullMenu, (await GetLayoutAsync(host)).Children);
    }

    [Fact]
    public async Task ClickingAnEnabledItemRunsItAndADisabledOneDoesNothing()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        var clicked = new List<int>();
        await using var tray = await StartTrayAsync(app, clicked: clicked.Add);
        using var host = await bus.ConnectAsync();

        await SendEventAsync(host, 1);
        await SendEventAsync(host, 3);

        Assert.Equal([3], clicked);
    }

    [Theory]
    [MemberData(nameof(EventGroups))]
    public async Task ClickingItemsInAnEventGroupRunsTheEnabledOnesAndReportsUnknownIds(int[] ids, int[] expectedClicks, int[] expectedUnknown)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        var clicked = new List<int>();
        await using var tray = await StartTrayAsync(app, clicked: clicked.Add);
        using var host = await bus.ConnectAsync();

        var unknown = await SendEventGroupAsync(host, ids);

        Assert.Equal(expectedClicks, clicked);
        Assert.Equal(expectedUnknown, unknown);
    }

    [Fact]
    public async Task AnEventGroupWithOnlyUnknownIdsIsAnError()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        await Assert.ThrowsAnyAsync<DBusExceptionBase>(() => SendEventGroupAsync(host, 99));
    }

    [Theory]
    [MemberData(nameof(AboutToShowGroups))]
    public async Task AboutToShowGroupReportsTheIdsTheMenuDoesNotHave(int[] ids, int[] expectedErrors)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var (updates, errors) = await AboutToShowGroupAsync(host, ids);

        Assert.Empty(updates);
        Assert.Equal(expectedErrors, errors);
    }

    [Fact]
    public async Task AnAboutToShowGroupWithOnlyUnknownIdsIsAnError()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        await Assert.ThrowsAnyAsync<DBusExceptionBase>(() => AboutToShowGroupAsync(host, 98, 99));
    }

    [Fact]
    public async Task AboutToShowGroupReportsItemsRemovedByAMenuUpdate()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        tray.Update(Idle with { Menu = [new TrayMenuItem(1, "Backing up 42%", Enabled: false), new TrayMenuItem(10, "Cancel Backup")] });
        var (_, errors) = await AboutToShowGroupAsync(host, 3, 10);

        Assert.Equal([3], errors);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(3)]
    public async Task AboutToShowAnItemOfTheMenuAsksForNoUpdate(int id)
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        Assert.False(await AboutToShowAsync(host, id));
    }

    [Fact]
    public async Task AboutToShowAnItemTheMenuDoesNotHaveIsAnError()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();

        var error = await Assert.ThrowsAsync<DBusErrorReplyException>(() => AboutToShowAsync(host, 99));

        Assert.Equal(InvalidArgs, error.ErrorName);
    }

    [Fact]
    public async Task ActivatingTheIconOpensTheApp()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        var activated = 0;
        await using var tray = await StartTrayAsync(app, activate: () => activated++);
        using var host = await bus.ConnectAsync();

        await host.CallMethodAsync(Call(host, StatusNotifierTray.ItemPath, ItemInterface, "Activate", "ii", (ref MessageWriter writer) =>
        {
            writer.WriteInt32(0);
            writer.WriteInt32(0);
        }));

        Assert.Equal(1, activated);
    }

    [Fact]
    public async Task TheHostCanHandOverAnActivationTokenBeforeActivating()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        var events = new ConcurrentQueue<string>();
        await using var tray = await StatusNotifierTray.StartAsync(app, "futo-backups", "/icons", Idle, () => events.Enqueue("activate"), _ => { }, activationToken: token => events.Enqueue($"token {token}"));
        using var host = await bus.ConnectAsync();

        await host.CallMethodAsync(Call(host, StatusNotifierTray.ItemPath, "org.kde.StatusNotifierItem", "ProvideXdgActivationToken", "s", (ref MessageWriter writer) => writer.WriteString("kwin-1234")));
        await host.CallMethodAsync(Call(host, StatusNotifierTray.ItemPath, "org.kde.StatusNotifierItem", "Activate", "ii", (ref MessageWriter writer) =>
        {
            writer.WriteInt32(0);
            writer.WriteInt32(0);
        }));

        Assert.Equal(["token kwin-1234", "activate"], events);
    }

    [Fact]
    public async Task PropertiesFollowTheLatestState()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();
        using var signals = await ItemSignals.WatchAsync(host, "NewIcon", "NewStatus");

        tray.Update(Idle with { IconName = "futo-backups-uploading-symbolic", Status = TrayStatus.NeedsAttention });

        await signals.ArrivalOf("NewIcon");
        Assert.Equal("NeedsAttention", await signals.ArrivalOf("NewStatus"));
        Assert.Equal("futo-backups-uploading-symbolic", (await GetPropertyAsync(host, "IconName")).GetString());
        Assert.Equal("NeedsAttention", (await GetPropertyAsync(host, "Status")).GetString());
        Assert.Equal(StatusNotifierTray.MenuPath, (await GetPropertyAsync(host, "Menu")).GetObjectPathAsString());
    }

    [Fact]
    public async Task ChangingOnlyTheIconAnnouncesTheToolTipThatShowsIt()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();
        using var signals = await ItemSignals.WatchAsync(host, "NewToolTip");
        var before = await GetLayoutAsync(host);

        tray.Update(Idle with { IconName = "futo-backups-uploading-symbolic" });

        await signals.ArrivalOf("NewToolTip");
        Assert.Equal("futo-backups-uploading-symbolic", (await GetPropertyAsync(host, "ToolTip")).GetItem(0).GetString());
        Assert.Equal(before.Revision, (await GetLayoutAsync(host)).Revision);
    }

    [Fact]
    public async Task ChangingTheMenuAnnouncesTheNewLayoutRevision()
    {
        Assert.SkipUnless(PrivateBus.IsAvailable, "needs dbus-daemon");
        await using var bus = await PrivateBus.StartAsync();
        using var app = await bus.ConnectAsync();
        await using var tray = await StartTrayAsync(app);
        using var host = await bus.ConnectAsync();
        var before = await GetLayoutAsync(host);
        var updated = new TaskCompletionSource<(uint Revision, int Parent)>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var watch = await host.WatchSignalAsync(
            Service,
            StatusNotifierTray.MenuPath,
            MenuInterface,
            "LayoutUpdated",
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                return (reader.ReadUInt32(), reader.ReadInt32());
            },
            (Notification<(uint Revision, int Parent)> notification) =>
            {
                if (notification.HasValue)
                {
                    updated.TrySetResult(notification.Value);
                }
            },
            ObserverFlags.None,
            false,
            null);

        tray.Update(Idle with { Menu = [new TrayMenuItem(1, "Backing up 42%", Enabled: false), new TrayMenuItem(10, "Cancel Backup")] });

        var signal = await updated.Task.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        var after = await GetLayoutAsync(host);
        Assert.True(signal.Revision > before.Revision);
        Assert.Equal(0, signal.Parent);
        Assert.Equal(signal.Revision, after.Revision);
        Assert.Equal(["1 label=Backing up 42% enabled=False", "10 label=Cancel Backup enabled=True"], after.Children);
    }

    private delegate void BodyWriter(ref MessageWriter writer);

    private static Task<StatusNotifierTray> StartTrayAsync(DBusConnection app, TrayState? state = null, Action? activate = null, Action<int>? clicked = null, TimeSpan? registrationWait = null) =>
        StatusNotifierTray.StartAsync(app, "futo-backups", "/icons", state ?? Idle, activate ?? (() => { }), clicked ?? (_ => { }), registrationWait);

    private static async Task WaitUntilRegisteredAsync(StatusNotifierTray tray)
    {
        var registered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Changed()
        {
            if (tray.IsRegistered)
            {
                registered.TrySetResult();
            }
        }

        tray.RegistrationChanged += Changed;
        try
        {
            Changed();
            await registered.Task.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);
        }
        finally
        {
            tray.RegistrationChanged -= Changed;
        }
    }

    private static MessageBuffer Call(DBusConnection connection, string path, string @interface, string member, string? signature, BodyWriter? body) =>
        CallTo(connection, Service, path, @interface, member, signature, body);

    private static MessageBuffer CallTo(DBusConnection connection, string destination, string path, string @interface, string member, string? signature, BodyWriter? body)
    {
        var writer = connection.GetMessageWriter();
        try
        {
            writer.WriteMethodCallHeader(destination: destination, path: path, @interface: @interface, member: member, signature: signature, flags: MessageFlags.None);
            body?.Invoke(ref writer);
            return writer.CreateMessage();
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static string Describe(int id, Dictionary<string, VariantValue> properties) =>
        string.Join(' ', properties
            .OrderByDescending(pair => pair.Key, StringComparer.Ordinal)
            .Select(pair => $"{pair.Key}={(pair.Key == "enabled" ? pair.Value.GetBool().ToString() : pair.Value.GetString())}")
            .Prepend($"{id}"));

    private static Task<VariantValue> GetPropertyAsync(DBusConnection connection, string name) =>
        GetPropertyAsync(connection, StatusNotifierTray.ItemPath, ItemInterface, name);

    private static Task<VariantValue> GetPropertyAsync(DBusConnection connection, string path, string @interface, string name) =>
        connection.CallMethodAsync(
            Call(connection, path, PropertiesInterface, "Get", "ss", (ref MessageWriter writer) =>
            {
                writer.WriteString(@interface);
                writer.WriteString(name);
            }),
            static (message, _) => message.GetBodyReader().ReadVariantValue(),
            null);

    private static Task<Dictionary<string, VariantValue>> GetAllAsync(DBusConnection connection, string path, string @interface) =>
        GetAllAsync(connection, Service, path, @interface);

    private static Task<Dictionary<string, VariantValue>> GetAllAsync(DBusConnection connection, string destination, string path, string @interface) =>
        connection.CallMethodAsync(
            CallTo(connection, destination, path, PropertiesInterface, "GetAll", "s", (ref MessageWriter writer) => writer.WriteString(@interface)),
            static (message, _) => message.GetBodyReader().ReadDictionaryOfStringToVariantValue(),
            null);

    private static Task SendEventAsync(DBusConnection connection, int id) =>
        connection.CallMethodAsync(Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "Event", "isvu", (ref MessageWriter writer) =>
        {
            writer.WriteInt32(id);
            writer.WriteString("clicked");
            writer.WriteVariantInt32(0);
            writer.WriteUInt32(0);
        }));

    private static Task<int[]> SendEventGroupAsync(DBusConnection connection, params int[] ids) =>
        connection.CallMethodAsync(
            Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "EventGroup", "a(isvu)", (ref MessageWriter writer) =>
            {
                var events = writer.WriteArrayStart(DBusType.Struct);
                foreach (var id in ids)
                {
                    writer.WriteStructureStart();
                    writer.WriteInt32(id);
                    writer.WriteString("clicked");
                    writer.WriteVariantInt32(0);
                    writer.WriteUInt32(0);
                }

                writer.WriteArrayEnd(events);
            }),
            static (message, _) => message.GetBodyReader().ReadArrayOfInt32(),
            null);

    private static Task<(int[] Updates, int[] Errors)> AboutToShowGroupAsync(DBusConnection connection, params int[] ids) =>
        connection.CallMethodAsync(
            Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "AboutToShowGroup", "ai", (ref MessageWriter writer) => writer.WriteArray(ids)),
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                return (reader.ReadArrayOfInt32(), reader.ReadArrayOfInt32());
            },
            null);

    private static Task<bool> AboutToShowAsync(DBusConnection connection, int id) =>
        connection.CallMethodAsync(
            Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "AboutToShow", "i", (ref MessageWriter writer) => writer.WriteInt32(id)),
            static (message, _) => message.GetBodyReader().ReadBool(),
            null);

    private static Task<(uint Revision, string Root, List<string> Children)> GetLayoutAsync(DBusConnection connection, int parentId = 0, int depth = -1, params string[] names) =>
        connection.CallMethodAsync(
            Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "GetLayout", "iias", (ref MessageWriter writer) =>
            {
                writer.WriteInt32(parentId);
                writer.WriteInt32(depth);
                writer.WriteArray(names);
            }),
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                var revision = reader.ReadUInt32();
                reader.AlignStruct();
                var root = Describe(reader.ReadInt32(), reader.ReadDictionaryOfStringToVariantValue());
                var children = new List<string>();
                var end = reader.ReadArrayStart(DBusType.Variant);
                while (reader.HasNext(end))
                {
                    var child = reader.ReadVariantValue();
                    children.Add(Describe(child.GetItem(0).GetInt32(), child.GetItem(1).GetDictionary<string, VariantValue>()));
                }

                return (revision, root, children);
            },
            null);

    private static Task<List<string>> GetGroupPropertiesAsync(DBusConnection connection, int[] ids, params string[] names) =>
        connection.CallMethodAsync(
            Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "GetGroupProperties", "aias", (ref MessageWriter writer) =>
            {
                writer.WriteArray(ids);
                writer.WriteArray(names);
            }),
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                var items = new List<string>();
                var end = reader.ReadArrayStart(DBusType.Struct);
                while (reader.HasNext(end))
                {
                    reader.AlignStruct();
                    items.Add(Describe(reader.ReadInt32(), reader.ReadDictionaryOfStringToVariantValue()));
                }

                return items;
            },
            null);

    private static Task<VariantValue> GetMenuItemPropertyAsync(DBusConnection connection, int id, string name) =>
        connection.CallMethodAsync(
            Call(connection, StatusNotifierTray.MenuPath, MenuInterface, "GetProperty", "is", (ref MessageWriter writer) =>
            {
                writer.WriteInt32(id);
                writer.WriteString(name);
            }),
            static (message, _) => message.GetBodyReader().ReadVariantValue(),
            null);

    private sealed class ItemSignals : IDisposable
    {
        private readonly Dictionary<string, TaskCompletionSource<string?>> arrivals = [];
        private readonly List<IDisposable> watches = [];

        public static async Task<ItemSignals> WatchAsync(DBusConnection connection, params string[] members)
        {
            var signals = new ItemSignals();
            foreach (var member in members)
            {
                var arrival = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
                signals.arrivals[member] = arrival;
                signals.watches.Add(await connection.WatchSignalAsync(
                    Service,
                    StatusNotifierTray.ItemPath,
                    ItemInterface,
                    member,
                    static (message, _) => message.SignatureAsString == "s" ? message.GetBodyReader().ReadString() : null,
                    (Notification<string?> notification) =>
                    {
                        if (notification.HasValue)
                        {
                            arrival.TrySetResult(notification.Value);
                        }
                    },
                    ObserverFlags.None,
                    false,
                    null));
            }

            return signals;
        }

        public Task<string?> ArrivalOf(string member) => arrivals[member].Task.WaitAsync(WaitLimit, TestContext.Current.CancellationToken);

        public void Dispose()
        {
            foreach (var watch in watches)
            {
                watch.Dispose();
            }
        }
    }

    private sealed class SilentPath(string path) : IPathMethodHandler
    {
        public string Path => path;

        public bool HandlesChildPaths => false;

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            context.ReplyError("org.example.Silent", "taken");
            return ValueTask.CompletedTask;
        }
    }

    private sealed record WatcherOptions(RequestNameOptions Name = RequestNameOptions.Default, bool LeavesFirst = false, bool Holds = false, bool Refuses = false);

    private sealed class FakeWatcher(DBusConnection connection, WatcherOptions options) : IPathMethodHandler, IAsyncDisposable
    {
        private readonly TaskCompletionSource received = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource answered = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public ConcurrentQueue<string> Registered { get; } = [];

        public ConcurrentQueue<string?> Destinations { get; } = [];

        public Task Received => received.Task;

        public Task Answered => answered.Task;

        public string Path => "/StatusNotifierWatcher";

        public bool HandlesChildPaths => false;

        public static Task<FakeWatcher> ServeAsync(DBusConnection connection, WatcherOptions? options = null) => Task.Run(async () =>
        {
            var settings = options ?? new WatcherOptions();
            var watcher = new FakeWatcher(connection, settings);
            connection.AddMethodHandler(watcher);
            await connection.RequestNameAsync(WatcherName, settings.Name).ConfigureAwait(false);
            return watcher;
        });

        public void Answer() => release.TrySetResult();

        public async ValueTask DisposeAsync()
        {
            Answer();
            if (Received.IsCompleted)
            {
                await Answered.WaitAsync(WaitLimit).ConfigureAwait(false);
            }
        }

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            if (context.Request.MemberAsString != "RegisterStatusNotifierItem")
            {
                context.ReplyUnknownMethodError();
                return ValueTask.CompletedTask;
            }

            Registered.Enqueue(context.Request.GetBodyReader().ReadString());
            Destinations.Enqueue(context.Request.DestinationAsString);
            context.DisposesAsynchronously = true;
            _ = AnswerAsync(context);
            return ValueTask.CompletedTask;
        }

        private async Task AnswerAsync(MethodContext context)
        {
            try
            {
                using (context)
                {
                    received.TrySetResult();
                    if (options.LeavesFirst)
                    {
                        await connection.ReleaseNameAsync(WatcherName).ConfigureAwait(false);
                    }

                    if (options.Holds)
                    {
                        await release.Task.ConfigureAwait(false);
                    }

                    if (options.Refuses)
                    {
                        context.ReplyError("org.freedesktop.DBus.Error.Failed", "refused");
                    }
                    else
                    {
                        using var writer = context.CreateReplyWriter(null);
                        context.Reply(writer.CreateMessage());
                    }

                    await connection.ListServicesAsync().ConfigureAwait(false);
                }

                answered.TrySetResult();
            }
            catch (DBusExceptionBase exception)
            {
                answered.TrySetException(exception);
            }
        }
    }
}
