using System.Diagnostics;
using System.Text;

using Tmds.DBus.Protocol;

namespace FutoBackups.Linux.Platform.Tray;

public sealed class StatusNotifierTray : IAsyncDisposable
{
    public const string ItemPath = "/StatusNotifierItem";
    public const string MenuPath = "/MenuBar";

    private const string BusName = "org.freedesktop.DBus";
    private const string BusPath = "/org/freedesktop/DBus";
    private const string PropertiesInterface = "org.freedesktop.DBus.Properties";
    private const string IntrospectableInterface = "org.freedesktop.DBus.Introspectable";
    private const string NameHasNoOwner = "org.freedesktop.DBus.Error.NameHasNoOwner";
    private const string InvalidArgs = "org.freedesktop.DBus.Error.InvalidArgs";
    private const string UnknownInterface = "org.freedesktop.DBus.Error.UnknownInterface";
    private const string UnknownProperty = "org.freedesktop.DBus.Error.UnknownProperty";
    private const string WatcherName = "org.kde.StatusNotifierWatcher";
    private const string WatcherPath = "/StatusNotifierWatcher";
    private const string ItemInterface = "org.kde.StatusNotifierItem";
    private const string MenuInterface = "com.canonical.dbusmenu";
    private const int RootId = 0;

    private static readonly TimeSpan DefaultRegistrationWait = TimeSpan.FromSeconds(2);

    private static readonly string[] ItemProperties = ["Category", "Id", "Title", "Status", "WindowId", "IconName", "IconThemePath", "ItemIsMenu", "Menu", "ToolTip"];
    private static readonly string[] MenuProperties = ["Version", "TextDirection", "Status"];
    private static readonly string[] PropertylessInterfaces = [PropertiesInterface, IntrospectableInterface, "org.freedesktop.DBus.Peer"];
    private static readonly string[] RootEntryProperties = ["children-display"];
    private static readonly string[] SeparatorEntryProperties = ["type"];
    private static readonly string[] StandardEntryProperties = ["label", "enabled"];

    private static readonly Dictionary<(string? Interface, string? Member), string> ArgumentTypes = new()
    {
        [(PropertiesInterface, "Get")] = "ss",
        [(PropertiesInterface, "GetAll")] = "s",
        [(MenuInterface, "GetLayout")] = "iias",
        [(MenuInterface, "GetGroupProperties")] = "aias",
        [(MenuInterface, "AboutToShow")] = "i",
        [(MenuInterface, "AboutToShowGroup")] = "ai",
        [(MenuInterface, "GetProperty")] = "is",
        [(MenuInterface, "Event")] = "isvu",
        [(MenuInterface, "EventGroup")] = "a(isvu)",
        [(ItemInterface, "ProvideXdgActivationToken")] = "s",
    };

    private readonly DBusConnection session;
    private readonly string id;
    private readonly string serviceName;
    private readonly string iconThemePath;
    private readonly Action activate;
    private readonly Action<int> menuClicked;
    private readonly Action<string> activationToken;
    private readonly Lock gate = new();
    private TrayState state;
    private uint revision = 1;
    private int generation;
    private bool registered;
    private bool disposed;
    private bool ownsName;
    private IDisposable? watcherWatch;

    private StatusNotifierTray(DBusConnection session, string id, string iconThemePath, TrayState state, Action activate, Action<int> menuClicked, Action<string>? activationToken)
    {
        this.session = session;
        this.id = id;
        this.iconThemePath = iconThemePath;
        this.state = state;
        this.activate = activate;
        this.menuClicked = menuClicked;
        this.activationToken = activationToken ?? (_ => { });
        serviceName = $"org.kde.StatusNotifierItem-{Environment.ProcessId}-1";
    }

    public bool IsRegistered
    {
        get
        {
            lock (gate)
            {
                return registered;
            }
        }
    }

    public event Action? RegistrationChanged;

    public static Task<StatusNotifierTray> StartAsync(DBusConnection session, string id, string iconThemePath, TrayState state, Action activate, Action<int> menuClicked, TimeSpan? registrationWait = null, Action<string>? activationToken = null) => Task.Run(async () =>
    {
        var tray = new StatusNotifierTray(session, id, iconThemePath, state, activate, menuClicked, activationToken);
        session.AddMethodHandlers([new ItemHandler(tray), new MenuHandler(tray)]);
        try
        {
            await session.RequestNameAsync(tray.serviceName, RequestNameOptions.Default).ConfigureAwait(false);
            tray.ownsName = true;
            await tray.FollowWatcherAsync(registrationWait ?? DefaultRegistrationWait).ConfigureAwait(false);
            return tray;
        }
        catch
        {
            await tray.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    });

    public void Update(TrayState next)
    {
        TrayState previous;
        lock (gate)
        {
            previous = state;
            state = next;
            if (!previous.Menu.SequenceEqual(next.Menu))
            {
                revision++;
            }
        }

        if (previous.IconName != next.IconName) Signal(ItemPath, ItemInterface, "NewIcon", null);
        if (previous.Title != next.Title) Signal(ItemPath, ItemInterface, "NewTitle", null);
        if (previous.ToolTip != next.ToolTip || previous.Title != next.Title || previous.IconName != next.IconName) Signal(ItemPath, ItemInterface, "NewToolTip", null);
        if (previous.Status != next.Status) Signal(ItemPath, ItemInterface, "NewStatus", StatusName(next.Status));
        if (!previous.Menu.SequenceEqual(next.Menu)) LayoutUpdated();
    }

    public async ValueTask DisposeAsync()
    {
        if (!MarkDisposed()) return;
        watcherWatch?.Dispose();
        try
        {
            session.RemoveMethodHandlers([ItemPath, MenuPath]);
            if (ownsName) await session.ReleaseNameAsync(serviceName).ConfigureAwait(false);
        }
        catch (ObjectDisposedException)
        {
        }
        catch (DBusExceptionBase)
        {
        }
    }

    private async Task FollowWatcherAsync(TimeSpan registrationWait)
    {
        watcherWatch = await session.WatchSignalAsync(
            BusName,
            BusPath,
            BusName,
            "NameOwnerChanged",
            static (message, _) =>
            {
                var reader = message.GetBodyReader();
                return (Name: reader.ReadString(), OldOwner: reader.ReadString(), NewOwner: reader.ReadString());
            },
            (Notification<(string Name, string OldOwner, string NewOwner)> notification) =>
            {
                if (notification.HasValue && notification.Value.Name == WatcherName)
                {
                    WatcherOwnerChanged(notification.Value.NewOwner);
                }
            },
            ObserverFlags.None,
            false,
            null).ConfigureAwait(false);
        var owner = await WatcherOwnerAsync().ConfigureAwait(false);
        if (owner is not null && NextGeneration(unlessOwnerChanged: true) is { } current)
        {
            await RegisterAsync(owner, current).WaitAsync(registrationWait).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        }
    }

    private void WatcherOwnerChanged(string owner)
    {
        if (NextGeneration(unlessOwnerChanged: false) is not { } current) return;
        Publish(current, false);
        if (owner.Length > 0)
        {
            _ = RegisterAsync(owner, current);
        }
    }

    private async Task<string?> WatcherOwnerAsync()
    {
        try
        {
            return await session.CallMethodAsync(GetNameOwner(), static (message, _) => message.GetBodyReader().ReadString(), null).ConfigureAwait(false);
        }
        catch (DBusErrorReplyException exception) when (exception.ErrorName == NameHasNoOwner)
        {
            return null;
        }
    }

    private async Task RegisterAsync(string owner, int current)
    {
        bool accepted;
        try
        {
            await session.CallMethodAsync(Register(owner)).ConfigureAwait(false);
            accepted = true;
        }
        catch (DBusExceptionBase)
        {
            accepted = false;
        }
        catch (ObjectDisposedException)
        {
            accepted = false;
        }

        Publish(current, accepted);
    }

    private int? NextGeneration(bool unlessOwnerChanged)
    {
        lock (gate)
        {
            if (disposed || (unlessOwnerChanged && generation != 0))
            {
                return null;
            }

            return ++generation;
        }
    }

    private void Publish(int current, bool accepted)
    {
        lock (gate)
        {
            if (disposed || current != generation || registered == accepted)
            {
                return;
            }

            registered = accepted;
        }

        RegistrationChanged?.Invoke();
    }

    private bool MarkDisposed()
    {
        lock (gate)
        {
            if (disposed)
            {
                return false;
            }

            disposed = true;
            registered = false;
            return true;
        }
    }

    private MessageBuffer GetNameOwner()
    {
        using var writer = session.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: BusName, path: BusPath, @interface: BusName, member: "GetNameOwner", signature: "s", flags: MessageFlags.None);
        writer.WriteString(WatcherName);
        return writer.CreateMessage();
    }

    private MessageBuffer Register(string owner)
    {
        using var writer = session.GetMessageWriter();
        writer.WriteMethodCallHeader(destination: owner, path: WatcherPath, @interface: WatcherName, member: "RegisterStatusNotifierItem", signature: "s", flags: MessageFlags.None);
        writer.WriteString(serviceName);
        return writer.CreateMessage();
    }

    private TrayState Current
    {
        get
        {
            lock (gate)
            {
                return state;
            }
        }
    }

    private (TrayState State, uint Revision) Snapshot
    {
        get
        {
            lock (gate)
            {
                return (state, revision);
            }
        }
    }

    private static string StatusName(TrayStatus status) => status switch
    {
        TrayStatus.Passive => "Passive",
        TrayStatus.NeedsAttention => "NeedsAttention",
        _ => "Active",
    };

    private void Signal(string path, string @interface, string member, string? argument)
    {
        using var writer = session.GetMessageWriter();
        writer.WriteSignalHeader(null, path, @interface, member, argument is null ? null : "s");
        if (argument is not null)
        {
            writer.WriteString(argument);
        }

        session.TrySendMessage(writer.CreateMessage());
    }

    private void LayoutUpdated()
    {
        using var writer = session.GetMessageWriter();
        writer.WriteSignalHeader(null, MenuPath, MenuInterface, "LayoutUpdated", "ui");
        writer.WriteUInt32(Snapshot.Revision);
        writer.WriteInt32(RootId);
        session.TrySendMessage(writer.CreateMessage());
    }

    private void WriteItemProperty(ref MessageWriter writer, string name)
    {
        var current = Current;
        switch (name)
        {
            case "Category":
                writer.WriteVariantString("ApplicationStatus");
                break;
            case "Id":
                writer.WriteVariantString(id);
                break;
            case "Title":
                writer.WriteVariantString(current.Title);
                break;
            case "Status":
                writer.WriteVariantString(StatusName(current.Status));
                break;
            case "WindowId":
                writer.WriteVariantUInt32(0);
                break;
            case "IconName":
                writer.WriteVariantString(current.IconName);
                break;
            case "IconThemePath":
                writer.WriteVariantString(iconThemePath);
                break;
            case "ItemIsMenu":
                writer.WriteVariantBool(false);
                break;
            case "Menu":
                writer.WriteVariantObjectPath(MenuPath);
                break;
            case "ToolTip":
                writer.WriteSignature("(sa(iiay)ss)");
                writer.WriteStructureStart();
                writer.WriteString(current.IconName);
                var pixmaps = writer.WriteArrayStart(DBusType.Struct);
                writer.WriteArrayEnd(pixmaps);
                writer.WriteString(current.Title);
                writer.WriteString(current.ToolTip);
                break;
            default:
                throw new UnreachableException();
        }
    }

    private static void WriteMenuProperty(ref MessageWriter writer, string name)
    {
        switch (name)
        {
            case "Version":
                writer.WriteVariantUInt32(3);
                break;
            case "TextDirection":
                writer.WriteVariantString("ltr");
                break;
            case "Status":
                writer.WriteVariantString("normal");
                break;
            default:
                throw new UnreachableException();
        }
    }

    private static bool StartEntryIfWanted(ref MessageWriter writer, IReadOnlySet<string> names, string name)
    {
        if (names.Count > 0 && !names.Contains(name)) return false;
        writer.WriteDictionaryEntryStart();
        writer.WriteString(name);
        return true;
    }

    private static string[] EntryProperties(TrayMenuItem? item) =>
        item is null ? RootEntryProperties : item.IsSeparator ? SeparatorEntryProperties : StandardEntryProperties;

    private static void WriteEntryProperty(ref MessageWriter writer, TrayMenuItem? item, string name)
    {
        switch (name)
        {
            case "children-display":
                writer.WriteVariantString("submenu");
                break;
            case "type":
                writer.WriteVariantString("separator");
                break;
            case "label" when item is not null:
                writer.WriteVariantString(item.Label.Replace("_", "__", StringComparison.Ordinal));
                break;
            case "enabled" when item is not null:
                writer.WriteVariantBool(item.Enabled);
                break;
            default:
                throw new UnreachableException();
        }
    }

    private static void WriteEntryProperties(ref MessageWriter writer, TrayMenuItem? item, IReadOnlySet<string> names)
    {
        var properties = writer.WriteDictionaryStart();
        foreach (var name in EntryProperties(item))
        {
            if (StartEntryIfWanted(ref writer, names, name)) WriteEntryProperty(ref writer, item, name);
        }

        writer.WriteDictionaryEnd(properties);
    }

    private static void WriteMenuItem(ref MessageWriter writer, TrayMenuItem item, IReadOnlySet<string> names)
    {
        writer.WriteStructureStart();
        writer.WriteInt32(item.Id);
        WriteEntryProperties(ref writer, item, names);
        var children = writer.WriteArrayStart(DBusType.Variant);
        writer.WriteArrayEnd(children);
    }

    private static void WriteRoot(ref MessageWriter writer, IEnumerable<TrayMenuItem> items, IReadOnlySet<string> names)
    {
        writer.WriteStructureStart();
        writer.WriteInt32(RootId);
        WriteEntryProperties(ref writer, null, names);
        var children = writer.WriteArrayStart(DBusType.Variant);
        foreach (var item in items)
        {
            writer.WriteSignature("(ia{sv}av)");
            WriteMenuItem(ref writer, item, names);
        }

        writer.WriteArrayEnd(children);
    }

    private void ReplyLayout(MethodContext context, int parentId, int depth, IReadOnlySet<string> names)
    {
        var (current, layoutRevision) = Snapshot;
        TrayMenuItem? parent = null;
        if (parentId != RootId)
        {
            parent = current.Menu.FirstOrDefault(item => item.Id == parentId);
            if (parent is null)
            {
                context.ReplyError(InvalidArgs, "Menu item not found");
                return;
            }
        }

        var writer = context.CreateReplyWriter("u(ia{sv}av)");
        try
        {
            writer.WriteUInt32(layoutRevision);
            if (parent is null)
            {
                WriteRoot(ref writer, depth == 0 ? [] : current.Menu, names);
            }
            else
            {
                WriteMenuItem(ref writer, parent, names);
            }

            context.Reply(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private void ReplyEntryProperty(MethodContext context, int itemId, string name)
    {
        TrayMenuItem? item = null;
        if (itemId != RootId)
        {
            item = Current.Menu.FirstOrDefault(entry => entry.Id == itemId);
            if (item is null)
            {
                context.ReplyError(InvalidArgs, "Menu item not found");
                return;
            }
        }

        if (!EntryProperties(item).Contains(name))
        {
            context.ReplyError(UnknownProperty, $"No property {name}");
            return;
        }

        var writer = context.CreateReplyWriter("v");
        try
        {
            WriteEntryProperty(ref writer, item, name);
            context.Reply(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private bool HandleEvent(IReadOnlyList<TrayMenuItem> menu, int itemId, string eventId)
    {
        if (itemId == RootId) return true;
        var item = menu.FirstOrDefault(item => item.Id == itemId);
        if (item is null) return false;
        if (eventId == "clicked" && item.Enabled && !item.IsSeparator) menuClicked(itemId);
        return true;
    }

    private static string Introspection(string @interface, string members) => new StringBuilder()
        .Append("<!DOCTYPE node PUBLIC \"-//freedesktop//DTD D-BUS Object Introspection 1.0//EN\" \"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd\">")
        .Append("<node><interface name=\"").Append(@interface).Append("\">").Append(members).Append("</interface></node>")
        .ToString();

    private sealed class ItemHandler(StatusNotifierTray tray) : IPathMethodHandler
    {
        private static readonly string Xml = Introspection(ItemInterface, """
            <property name="Category" type="s" access="read"/><property name="Id" type="s" access="read"/><property name="Title" type="s" access="read"/>
            <property name="Status" type="s" access="read"/><property name="WindowId" type="u" access="read"/><property name="IconName" type="s" access="read"/>
            <property name="IconThemePath" type="s" access="read"/><property name="ItemIsMenu" type="b" access="read"/><property name="Menu" type="o" access="read"/>
            <property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
            <method name="Activate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
            <method name="SecondaryActivate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
            <method name="ContextMenu"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
            <method name="Scroll"><arg name="delta" type="i" direction="in"/><arg name="orientation" type="s" direction="in"/></method>
            <method name="ProvideXdgActivationToken"><arg name="token" type="s" direction="in"/></method>
            <signal name="NewTitle"/><signal name="NewIcon"/><signal name="NewToolTip"/><signal name="NewStatus"><arg name="status" type="s"/></signal>
            """);

        public string Path => ItemPath;

        public bool HandlesChildPaths => false;

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            if (RejectedArguments(context)) return ValueTask.CompletedTask;
            switch (request.InterfaceAsString, request.MemberAsString)
            {
                case (IntrospectableInterface, "Introspect"):
                    ReplyString(context, Xml);
                    break;
                case (PropertiesInterface, "Get"):
                    ReplyProperty(context, ItemInterface, ItemProperties, tray.WriteItemProperty);
                    break;
                case (PropertiesInterface, "GetAll"):
                    ReplyAllProperties(context, ItemInterface, ItemProperties, tray.WriteItemProperty);
                    break;
                case (ItemInterface, "Activate"):
                case (ItemInterface, "SecondaryActivate"):
                    tray.activate();
                    ReplyEmpty(context);
                    break;
                case (ItemInterface, "ProvideXdgActivationToken"):
                    tray.activationToken(request.GetBodyReader().ReadString());
                    ReplyEmpty(context);
                    break;
                case (ItemInterface, "ContextMenu"):
                case (ItemInterface, "Scroll"):
                    ReplyEmpty(context);
                    break;
                default:
                    context.ReplyUnknownMethodError();
                    break;
            }

            return ValueTask.CompletedTask;
        }
    }

    private sealed class MenuHandler(StatusNotifierTray tray) : IPathMethodHandler
    {
        private static readonly string Xml = Introspection(MenuInterface, """
            <property name="Version" type="u" access="read"/><property name="TextDirection" type="s" access="read"/><property name="Status" type="s" access="read"/>
            <method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/><arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
            <method name="GetGroupProperties"><arg type="ai" direction="in"/><arg type="as" direction="in"/><arg type="a(ia{sv})" direction="out"/></method>
            <method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
            <method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
            <method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
            <method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
            <method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
            <signal name="LayoutUpdated"><arg type="u"/><arg type="i"/></signal>
            """);

        public string Path => MenuPath;

        public bool HandlesChildPaths => false;

        public ValueTask HandleMethodAsync(MethodContext context)
        {
            var request = context.Request;
            if (RejectedArguments(context)) return ValueTask.CompletedTask;
            switch (request.InterfaceAsString, request.MemberAsString)
            {
                case (IntrospectableInterface, "Introspect"):
                    ReplyString(context, Xml);
                    break;
                case (PropertiesInterface, "Get"):
                    ReplyProperty(context, MenuInterface, MenuProperties, WriteMenuProperty);
                    break;
                case (PropertiesInterface, "GetAll"):
                    ReplyAllProperties(context, MenuInterface, MenuProperties, WriteMenuProperty);
                    break;
                case (MenuInterface, "GetLayout"):
                    {
                        var reader = request.GetBodyReader();
                        var parentId = reader.ReadInt32();
                        var depth = reader.ReadInt32();
                        var names = reader.ReadArrayOfString().ToHashSet(StringComparer.Ordinal);
                        tray.ReplyLayout(context, parentId, depth, names);
                        break;
                    }

                case (MenuInterface, "GetGroupProperties"):
                    {
                        var reader = request.GetBodyReader();
                        var ids = reader.ReadArrayOfInt32().ToHashSet();
                        var names = reader.ReadArrayOfString().ToHashSet(StringComparer.Ordinal);
                        var writer = context.CreateReplyWriter("a(ia{sv})");
                        try
                        {
                            var items = writer.WriteArrayStart(DBusType.Struct);
                            if (ids.Count == 0 || ids.Contains(RootId))
                            {
                                writer.WriteStructureStart();
                                writer.WriteInt32(RootId);
                                WriteEntryProperties(ref writer, null, names);
                            }

                            foreach (var item in tray.Current.Menu.Where(item => ids.Count == 0 || ids.Contains(item.Id)))
                            {
                                writer.WriteStructureStart();
                                writer.WriteInt32(item.Id);
                                WriteEntryProperties(ref writer, item, names);
                            }

                            writer.WriteArrayEnd(items);
                            context.Reply(writer.CreateMessage());
                        }
                        finally
                        {
                            writer.Dispose();
                        }

                        break;
                    }

                case (MenuInterface, "GetProperty"):
                    {
                        var reader = request.GetBodyReader();
                        var itemId = reader.ReadInt32();
                        tray.ReplyEntryProperty(context, itemId, reader.ReadString());
                        break;
                    }

                case (MenuInterface, "Event"):
                    {
                        var reader = request.GetBodyReader();
                        var itemId = reader.ReadInt32();
                        var eventId = reader.ReadString();
                        tray.HandleEvent(tray.Current.Menu, itemId, eventId);
                        ReplyEmpty(context);
                        break;
                    }

                case (MenuInterface, "EventGroup"):
                    ReplyEventGroup(context);
                    break;
                case (MenuInterface, "AboutToShow"):
                    {
                        var itemId = request.GetBodyReader().ReadInt32();
                        if (itemId != RootId && tray.Current.Menu.All(item => item.Id != itemId))
                        {
                            context.ReplyError(InvalidArgs, "Menu item not found");
                            break;
                        }

                        var writer = context.CreateReplyWriter("b");
                        try
                        {
                            writer.WriteBool(false);
                            context.Reply(writer.CreateMessage());
                        }
                        finally
                        {
                            writer.Dispose();
                        }

                        break;
                    }

                case (MenuInterface, "AboutToShowGroup"):
                    ReplyAboutToShowGroup(context);
                    break;

                default:
                    context.ReplyUnknownMethodError();
                    break;
            }

            return ValueTask.CompletedTask;
        }

        private void ReplyEventGroup(MethodContext context)
        {
            var reader = context.Request.GetBodyReader();
            var events = new List<(int ItemId, string EventId)>();
            var end = reader.ReadArrayStart(DBusType.Struct);
            while (reader.HasNext(end))
            {
                reader.AlignStruct();
                var itemId = reader.ReadInt32();
                var eventId = reader.ReadString();
                reader.ReadVariantValue();
                reader.ReadUInt32();
                events.Add((itemId, eventId));
            }

            var menu = tray.Current.Menu;
            var unknown = new List<int>();
            foreach (var (itemId, eventId) in events)
            {
                if (!tray.HandleEvent(menu, itemId, eventId)) unknown.Add(itemId);
            }

            if (events.Count > 0 && unknown.Count == events.Count)
            {
                context.ReplyError(InvalidArgs, "Menu items not found");
                return;
            }

            var writer = context.CreateReplyWriter("ai");
            try
            {
                writer.WriteArray(unknown);
                context.Reply(writer.CreateMessage());
            }
            finally
            {
                writer.Dispose();
            }
        }

        private void ReplyAboutToShowGroup(MethodContext context)
        {
            var ids = context.Request.GetBodyReader().ReadArrayOfInt32();
            var menu = tray.Current.Menu;
            var unknown = ids.Where(itemId => itemId != RootId && menu.All(item => item.Id != itemId)).ToList();
            if (ids.Length > 0 && unknown.Count == ids.Length)
            {
                context.ReplyError(InvalidArgs, "Menu items not found");
                return;
            }

            var writer = context.CreateReplyWriter("aiai");
            try
            {
                var updates = writer.WriteArrayStart(DBusType.Int32);
                writer.WriteArrayEnd(updates);
                writer.WriteArray(unknown);
                context.Reply(writer.CreateMessage());
            }
            finally
            {
                writer.Dispose();
            }
        }
    }

    private delegate void PropertyWriter(ref MessageWriter writer, string name);

    private static void ReplyProperty(MethodContext context, string @interface, string[] names, PropertyWriter write)
    {
        var reader = context.Request.GetBodyReader();
        var requested = reader.ReadString();
        var name = reader.ReadString();
        if (!Implements(@interface, requested))
        {
            context.ReplyError(UnknownInterface, $"No interface {requested}");
            return;
        }

        if ((requested.Length > 0 && requested != @interface) || !names.Contains(name))
        {
            context.ReplyError(UnknownProperty, $"No property {name}");
            return;
        }

        var writer = context.CreateReplyWriter("v");
        try
        {
            write(ref writer, name);
            context.Reply(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static bool RejectedArguments(MethodContext context)
    {
        var request = context.Request;
        if (!ArgumentTypes.TryGetValue((request.InterfaceAsString, request.MemberAsString), out var expected) || request.SignatureAsString == expected) return false;
        context.ReplyError(InvalidArgs, $"Expected arguments of type {expected}");
        return true;
    }

    private static void ReplyAllProperties(MethodContext context, string @interface, string[] names, PropertyWriter write)
    {
        var requested = context.Request.GetBodyReader().ReadString();
        if (!Implements(@interface, requested))
        {
            context.ReplyError(UnknownInterface, $"No interface {requested}");
            return;
        }

        var writer = context.CreateReplyWriter("a{sv}");
        try
        {
            var all = writer.WriteDictionaryStart();
            foreach (var name in requested.Length == 0 || requested == @interface ? names : [])
            {
                writer.WriteDictionaryEntryStart();
                writer.WriteString(name);
                write(ref writer, name);
            }

            writer.WriteDictionaryEnd(all);
            context.Reply(writer.CreateMessage());
        }
        finally
        {
            writer.Dispose();
        }
    }

    private static bool Implements(string @interface, string requested) => requested.Length == 0 || requested == @interface || PropertylessInterfaces.Contains(requested);

    private static void ReplyEmpty(MethodContext context)
    {
        using var writer = context.CreateReplyWriter(null);
        context.Reply(writer.CreateMessage());
    }

    private static void ReplyString(MethodContext context, string value)
    {
        using var writer = context.CreateReplyWriter("s");
        writer.WriteString(value);
        context.Reply(writer.CreateMessage());
    }
}
