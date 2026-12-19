#!/usr/bin/env python3
import array
import os
import socket
import struct
import sys

from gi.repository import Gio, GLib

HELPER = """
<node>
  <interface name="org.futo.Backups.Helper1">
    <method name="Probe"><arg type="h" direction="in"/><arg type="aa{sv}" direction="out"/></method>
    <method name="ProbeDiagnostics"><arg type="h" direction="in"/><arg type="aa{sv}" direction="out"/></method>
    <method name="RecentLog"><arg type="as" direction="out"/></method>
    <property name="Version" type="s" access="read"/>
    <property name="Protocol" type="u" access="read"/>
  </interface>
</node>
"""

LIVE = {"Videos": ("ext4", "no-snapshots", "ext4 has no disk snapshots"), "Music": ("xfs", "pool-full", "thin pool vg0/pool is 85% full"), "Downloads": ("nfs4", "network", "network filesystem")}
SNAPSHOT = {"Documents": "btrfs", "Desktop": "btrfs", "Pictures": "zfs"}


def entry(path, filesystem, method, snapshot, reason, detail, **extra):
    values = {"path": GLib.Variant("s", path), "filesystem": GLib.Variant("s", filesystem), "method": GLib.Variant("s", method), "snapshot": GLib.Variant("b", snapshot), "reason": GLib.Variant("s", reason), "detail": GLib.Variant("s", detail)}
    values.update(extra)
    return values


def nested(path, filesystem, source, reason, detail):
    return entry(path, filesystem, "btrfs" if source == "snapshot" else "none", source == "snapshot", reason, detail, source=GLib.Variant("s", source))


def probe(path):
    name = os.path.basename(path.rstrip("/"))
    if name in SNAPSHOT:
        inner = []
        if name == "Documents":
            inner = [
                nested(path + "/nas", "nfs4", "skipped", "network", "network filesystem"),
                nested(path + "/drive", "fuse.rclone", "skipped", "fuse", "FUSE filesystem"),
                nested(path + "/games", "ext4", "live", "no-snapshots", "ext4 has no disk snapshots"),
            ]
        return entry(path, SNAPSHOT[name], SNAPSHOT[name], True, "", "", nested=GLib.Variant("aa{sv}", inner))
    filesystem, reason, detail = LIVE.get(name, LIVE["Videos"])
    return entry(path, filesystem, "none", False, reason, detail, nested=GLib.Variant("aa{sv}", []))


def read_folders(channel):
    fds = array.array("i")
    with socket.socket(fileno=channel) as peer:
        peer.settimeout(2)
        try:
            header, ancillary, flags, _ = peer.recvmsg(5, socket.CMSG_SPACE(64 * fds.itemsize), socket.MSG_CMSG_CLOEXEC)
            for level, kind, data in ancillary:
                if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                    fds.frombytes(data)
            folders, writable = struct.unpack("<HH", header)
            if flags & socket.MSG_CTRUNC or folders != len(fds) or writable or peer.recv(1):
                raise ValueError("Invalid folder channel frame")
            return [os.readlink(f"/proc/self/fd/{fd}") for fd in fds]
        finally:
            for fd in fds:
                os.close(fd)


def serve(calls_file, helper):
    version, _, protocol = helper.partition(":")
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)

    def called(connection, sender, path, interface, method, parameters, invocation):
        if method == "RecentLog":
            with open(calls_file, "a", encoding="utf-8") as out:
                out.write("RecentLog\n")
            invocation.return_value(GLib.Variant("(as)", (["probe completed for 2 folders", "server token=mock-server-token"],)))
            return
        handles = invocation.get_message().get_unix_fd_list()
        try:
            folders = read_folders(handles.get(parameters.unpack()[0]))
        except (OSError, ValueError, struct.error) as error:
            invocation.return_dbus_error("org.futo.Backups.Helper1.Error.InvalidArgs", str(error))
            return
        with open(calls_file, "a", encoding="utf-8") as out:
            out.write(f"{method} {' '.join(folders)}\n")
        invocation.return_value(GLib.Variant("(aa{sv})", ([probe(folder) for folder in folders],)))

    def read(connection, sender, path, interface, name):
        return GLib.Variant("u", int(protocol or 3)) if name == "Protocol" else GLib.Variant("s", version)

    info = Gio.DBusNodeInfo.new_for_xml(HELPER)
    bus.register_object("/org/futo/Backups/Helper1", info.interfaces[0], called, read, None)
    Gio.bus_own_name_on_connection(bus, "org.futo.Backups.Helper1", Gio.BusNameOwnerFlags.NONE, None, None)
    open(calls_file, "w").close()
    GLib.MainLoop().run()


serve(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "0.1.0")
