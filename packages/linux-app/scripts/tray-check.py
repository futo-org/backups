#!/usr/bin/env python3
import os
import sys

from gi.repository import Gio, GLib

WATCHER = """
<node>
  <interface name="org.kde.StatusNotifierWatcher">
    <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
    <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
    <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
    <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
    <property name="ProtocolVersion" type="i" access="read"/>
    <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
    <signal name="StatusNotifierHostRegistered"/>
  </interface>
</node>
"""


def watch(items_file):
    items = []
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)

    def called(connection, sender, path, interface, method, parameters, invocation):
        if method == "RegisterStatusNotifierItem":
            item = parameters.unpack()[0]
            items.append(f"{sender} {item}")
            with open(items_file, "w") as out:
                out.write("\n".join(items) + "\n")
        invocation.return_value(None)

    def get(connection, sender, path, interface, name):
        if name == "RegisteredStatusNotifierItems":
            return GLib.Variant("as", [line.split()[1] for line in items])
        if name == "IsStatusNotifierHostRegistered":
            return GLib.Variant("b", True)
        return GLib.Variant("i", 0)

    info = Gio.DBusNodeInfo.new_for_xml(WATCHER)
    bus.register_object("/StatusNotifierWatcher", info.interfaces[0], called, get, None)
    Gio.bus_own_name_on_connection(bus, "org.kde.StatusNotifierWatcher", Gio.BusNameOwnerFlags.NONE, None, None)
    open(items_file, "w").close()
    GLib.MainLoop().run()


def item():
    lines = [line.split() for line in open(os.environ["TRAY_ITEMS"]).read().splitlines() if line]
    if not lines:
        sys.exit("no tray item registered")
    return lines[-1][1]


def call(bus, name, path, interface, method, arguments, reply):
    return bus.call_sync(name, path, interface, method, arguments, GLib.VariantType(reply), Gio.DBusCallFlags.NONE, 5000, None).unpack()


def dump():
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    name = item()
    owner = call(bus, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", GLib.Variant("(s)", (name,)), "(b)")[0]
    print(f"item {name} owned={owner}")
    if not owner:
        return
    properties = call(bus, name, "/StatusNotifierItem", "org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", ("org.kde.StatusNotifierItem",)), "(a{sv})")[0]
    print(f"status={properties['Status']} icon={properties['IconName']} tooltip={properties['ToolTip'][3]!r}")
    _, layout = call(bus, name, properties["Menu"], "com.canonical.dbusmenu", "GetLayout", GLib.Variant("(iias)", (0, -1, [])), "(u(ia{sv}av))")
    for child in layout[2]:
        identifier, values, _ = child
        if values.get("type") == "separator":
            print(f"  {identifier} ----")
        else:
            print(f"  {identifier} {values.get('label')!r} enabled={values.get('enabled', True)}")


def click(identifier):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    call(bus, item(), "/MenuBar", "com.canonical.dbusmenu", "Event", GLib.Variant("(isvu)", (int(identifier), "clicked", GLib.Variant("i", 0), 0)), "()")


def token(value):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    call(bus, item(), "/StatusNotifierItem", "org.kde.StatusNotifierItem", "ProvideXdgActivationToken", GLib.Variant("(s)", (value,)), "()")
    call(bus, item(), "/StatusNotifierItem", "org.kde.StatusNotifierItem", "Activate", GLib.Variant("(ii)", (0, 0)), "()")


commands = {"watch": watch, "dump": dump, "click": click, "token": token}
commands[sys.argv[1]](*sys.argv[2:])
