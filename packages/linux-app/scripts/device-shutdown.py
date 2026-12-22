import configparser
import os
import pathlib
import signal
import socket
import subprocess
import sys
import tempfile
import time


def managed():
    parent = os.getppid()
    with subprocess.Popen(
        [sys.executable, __file__, "proxy"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as proxy:
        assert proxy.stdout.readline() == b"ready\n"
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
            notify.sendto(b"READY=1", os.environ["NOTIFY_SOCKET"].replace("@", "\0", 1))
        for _ in sys.stdin:
            pass
        time.sleep(0.2)
        assert os.getppid() == parent
        reply, _ = proxy.communicate(b"cleanup\n", timeout=5)
        assert proxy.returncode == 0 and reply == b"done\n"
        pathlib.Path.home().joinpath("clean").touch()


def check_shutdown(stop_signal):
    with tempfile.TemporaryDirectory() as directory, socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
        root = pathlib.Path(directory)
        notify.bind(str(root / "notify"))
        notify.settimeout(10)
        env = {**os.environ, "HOME": directory, "NOTIFY_SOCKET": str(root / "notify")}
        service = subprocess.Popen(["/usr/bin/futo-backups", "--device-service"], env=env, start_new_session=True)
        try:
            assert notify.recv(512) == b"READY=1"
            service.send_signal(stop_signal)
            assert service.wait(timeout=35) == 0
            assert (root / "clean").is_file()
        finally:
            if service.poll() is None:
                os.killpg(service.pid, signal.SIGKILL)
                service.wait()


if sys.argv[1:] == ["proxy"]:
    print("ready", flush=True)
    assert input() == "cleanup"
    print("done")
elif sys.argv[1:] == ["managed"]:
    managed()
else:
    unit = configparser.ConfigParser()
    assert unit.read("/usr/lib/systemd/user/futo-backups-devices.service")
    assert unit["Service"]["KillMode"] == "mixed"
    for stop_signal in (signal.SIGTERM, signal.SIGINT):
        check_shutdown(stop_signal)
    print("Managed shutdown kept the proxy available through cleanup")
