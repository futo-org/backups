import fcntl
import json
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time


def check(args, key, term="xterm-256color"):
    master, slave = pty.openpty()
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 96, 0, 0))
        before = termios.tcgetattr(slave)
        process = subprocess.Popen(
            [sys.argv[1], *args], stdin=slave, stdout=slave, stderr=slave,
            env={"TERM": term, "LANG": "C.UTF-8", "HOME": "/root"},
        )
        output = bytearray()
        sent = False
        deadline = time.monotonic() + 15
        try:
            while time.monotonic() < deadline:
                if select.select([master], [], [], 0.05)[0]:
                    output.extend(os.read(master, 65536))
                    if key and not sent and b"No backups configured" in output:
                        os.write(master, key)
                        sent = True
                elif process.poll() is not None:
                    break
            else:
                raise TimeoutError(f"Terminal did not exit for {args}: {output[-250:]!r}")
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()

        assert before == termios.tcgetattr(slave), f"Terminal modes changed for {args}"
        if key:
            assert sent and process.returncode == 0, (args, process.returncode, output[-250:])
            assert b"\x1b[?1049h" in output and b"\x1b[?1049l" in output
            assert b"\x1b[?25h" in output
        else:
            assert process.returncode == 3 and b"\x1b[" not in output, (args, process.returncode, output[-250:])
            if "--json" in args:
                assert not json.loads(output)["result"]["setUp"]
    finally:
        os.close(slave)
        os.close(master)


check([], b"q")
check(["tui"], b"\x03")
check(["tui", "--json"], None)
check(["tui", "--non-interactive"], None)
check(["dashboard"], None, term="dumb")
print("CLI terminal modes, navigation and plain output passed")
