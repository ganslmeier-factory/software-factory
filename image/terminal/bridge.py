"""Verbindet stdin/stdout mit einer tmux-Sitzung in einem echten Terminal (PTY).

Aufruf: bridge.py <sitzung> <repo> <spalten> <zeilen>
stdin kommt in Paketen: 1 Byte Art, 4 Byte Länge (big endian), Inhalt.
  Art 0 = Tastatureingabe, Art 1 = neue Größe (2x 2 Byte: Spalten, Zeilen)
stdout ist die rohe Terminal-Ausgabe. Endet stdin (Tab zu), trennt sich nur der Client, die Sitzung läuft weiter.
"""
import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

HERE = os.path.dirname(os.path.abspath(__file__))


def set_size(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main():
    session, repo, cols, rows = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    pid, fd = pty.fork()
    if pid == 0:
        set_size(0, cols, rows)
        os.environ["TERM"] = "xterm-256color"
        os.execvp("tmux", ["tmux", "-u", "-f", f"{HERE}/tmux.conf", "new-session", "-A", "-s", session,
                           f"{HERE}/session.sh", repo])
    os.set_blocking(fd, False)
    inbuf, out = b"", b""
    while True:
        readable, writable, _ = select.select([0, fd], [fd] if out else [], [])
        if fd in readable:
            try:
                data = os.read(fd, 65536)
            except OSError as e:
                if e.errno == errno.EAGAIN:
                    continue
                break  # EIO: tmux ist weg
            if not data:
                break
            view = memoryview(data)
            while view:
                view = view[os.write(1, view):]
        if fd in writable:
            try:
                out = out[os.write(fd, out):]
            except BlockingIOError:
                pass
        if 0 in readable:
            data = os.read(0, 65536)
            if not data:
                break
            inbuf += data
            while len(inbuf) >= 5:
                kind, length = struct.unpack(">BI", inbuf[:5])
                if len(inbuf) < 5 + length:
                    break
                body, inbuf = inbuf[5:5 + length], inbuf[5 + length:]
                if kind == 0:
                    out += body
                elif kind == 1:
                    set_size(fd, *struct.unpack(">HH", body))
    try:
        os.kill(pid, signal.SIGHUP)
    except ProcessLookupError:
        pass


main()
