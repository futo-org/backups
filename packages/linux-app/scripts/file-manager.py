#!/usr/bin/env python3
import sys

from gi.repository import Gio, GLib

FILE_MANAGER = """
<node>
  <interface name="org.freedesktop.FileManager1">
    <method name="ShowFolders"><arg type="as" direction="in"/><arg type="s" direction="in"/></method>
    <method name="ShowItems"><arg type="as" direction="in"/><arg type="s" direction="in"/></method>
    <method name="ShowItemProperties"><arg type="as" direction="in"/><arg type="s" direction="in"/></method>
  </interface>
</node>
"""


def serve(calls_file):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)

    def called(connection, sender, path, interface, method, parameters, invocation):
        uris, _ = parameters.unpack()
        with open(calls_file, "a", encoding="utf-8") as out:
            out.write(f"{method} {' '.join(uris)}\n")
        invocation.return_value(None)

    info = Gio.DBusNodeInfo.new_for_xml(FILE_MANAGER)
    bus.register_object("/org/freedesktop/FileManager1", info.interfaces[0], called, None, None)
    Gio.bus_own_name_on_connection(bus, "org.freedesktop.FileManager1", Gio.BusNameOwnerFlags.NONE, None, None)
    open(calls_file, "w").close()
    GLib.MainLoop().run()


serve(sys.argv[1])
