"""Exercise the packaged managed display on an isolated GPU-backed Wayland seat.

Pass the built binary as the only argument. Requires python3-gi, GTK3, Xwayland,
and a working DRM render node. The test never joins the physical display.
"""
import json
import os
from pathlib import Path
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time

PACKET = struct.Struct("<IBBHQIHH")
MAGIC = 0x31444B53


def gtk_client(directory, role):
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, Gtk

    window = Gtk.Window(title=role)
    entry = Gtk.Entry()
    entry.connect("changed", lambda widget: (directory / (role + ".text")).write_text(widget.get_text()))
    contents = Gtk.Fixed()
    contents.put(entry, 0, 0)
    window.add(contents)
    entry.grab_focus()
    window.add_events(Gdk.EventMask.TOUCH_MASK | Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK
                      | Gdk.EventMask.KEY_PRESS_MASK | Gdk.EventMask.KEY_RELEASE_MASK | Gdk.EventMask.SCROLL_MASK
                      | Gdk.EventMask.SMOOTH_SCROLL_MASK | Gdk.EventMask.POINTER_MOTION_MASK)

    def receive(_window, event):
        if event.type.value_name.startswith("GDK_TOUCH_"):
            point = [event.type.value_name, hash(event.get_event_sequence()), int(event.x), int(event.y)]
            with (directory / (role + ".events")).open("a") as output:
                print(json.dumps(point), file=output)
            return True
        name = event.type.value_name
        if name in ("GDK_BUTTON_PRESS", "GDK_BUTTON_RELEASE", "GDK_KEY_PRESS", "GDK_KEY_RELEASE", "GDK_SCROLL"):
            info = [name, event.keyval if name.startswith("GDK_KEY") else 0, int(event.state)]
            with (directory / (role + ".devices")).open("a") as output:
                print(json.dumps(info), file=output)
            # Let GTK deliver key events to the actual input widget.
            return not name.startswith("GDK_KEY")
        return False

    window.connect("event", receive)
    window.show_all()
    if role == "owner":
        def painted(clock):
            display = window.get_display()
            monitor = display.get_monitor_at_window(window.get_window()).get_geometry()
            if window.get_allocated_width() < monitor.width or window.get_allocated_height() < monitor.height:
                return
            # Wayland can map the entry at its natural size before applying the
            # compositor's output-sized configure. Wait for that buffer's commit.
            display.sync()
            (directory / "owner.painted").touch()
            clock.disconnect(handler)

        handler = window.get_frame_clock().connect("after-paint", painted)
    (directory / (role + ".mapped")).write_text(json.dumps({
        key: os.environ[key] for key in ("DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR") if key in os.environ
    }))
    Gtk.main()


def await_condition(check, description):
    until = time.monotonic() + 7
    while not check() and time.monotonic() < until:
        time.sleep(0.02)
    assert check(), description() if callable(description) else description


def read_events(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def verify(binary, backend, outer=False):
    with tempfile.TemporaryDirectory() as temp:
        d = Path(temp)
        client = [sys.executable, str(Path(__file__).resolve()), "--client", temp]
        env = dict(os.environ, WLR_BACKENDS="headless", WLR_RENDERER="gles2",
                   WLR_HEADLESS_OUTPUTS="1", XDG_RUNTIME_DIR=temp, GDK_BACKEND=backend)
        if outer:
            env.update(WLR_BACKENDS="x11", WLR_RENDERER="pixman")
            assert env["DISPLAY"] != ":0", "use a dedicated X display for this test"
        else:
            env.pop("DISPLAY", None)
        env.pop("WAYLAND_DISPLAY", None)
        local, peer = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        local.settimeout(8)
        args = [binary, "--input-fd", str(peer.fileno()), "--", *client, "owner"]
        process = subprocess.Popen(args, env=env, pass_fds=(peer.fileno(),))
        peer.close()
        foreign = None

        def send(op, generation, identifier=0, x=0, y=0):
            local.sendall(PACKET.pack(MAGIC, 1, op, 0, generation, identifier, x, y))

        try:
            assert local.recv(24) == PACKET.pack(MAGIC, 1, 15, 0, 0, 0, 0, 0), "private seat not created"
            assert local.recv(24) == PACKET.pack(MAGIC, 1, 1, 0, 0, 0, 0, 0), "owned surface not ready"
            await_condition((d / "owner.mapped").exists, "owner did not start")
            # A second process shares the UID and private addresses but is outside the app tree.
            addresses = json.loads((d / "owner.mapped").read_text())
            foreign = subprocess.Popen([*client, "foreign"], env={**env, **addresses})
            if backend == "x11":
                await_condition((d / "foreign.mapped").exists, "foreign X11 request missing")
            else:
                await_condition(lambda: foreign.poll() is not None, "foreign Wayland globals visible")

            await_condition((d / "owner.painted").exists, "owner did not render an output-sized frame")
            events = d / "owner.events"
            send(2, 1)
            send(3, 1, 12, 14000, 25000)
            send(3, 1, 29, 38000, 40000)
            send(6, 1)
            await_condition(lambda: len(read_events(events)) >= 2, lambda: (backend, "native down", read_events(events)))
            send(4, 1, 12, 16000, 26000)
            send(4, 1, 29, 41000, 43000)
            send(6, 1)
            await_condition(lambda: len(read_events(events)) >= 4, lambda: (backend, "native motion", read_events(events)))
            recorded = read_events(events)
            assert [p[0] for p in recorded[:4]] == ["GDK_TOUCH_BEGIN"] * 2 + ["GDK_TOUCH_UPDATE"] * 2, recorded
            assert recorded[0][1] != recorded[1][1]
            send(2, 2)  # Changing authority must release both previous touches.
            await_condition(lambda: len(read_events(events)) >= 6, "both contacts retired")
            for p in read_events(events)[4:6]:
                assert p[0] in ("GDK_TOUCH_CANCEL", "GDK_TOUCH_END"), p
            send(3, 1, 88, 13000, 13000)
            send(6, 1)
            send(3, 2, 99, 18000, 18000)
            send(6, 2)
            send(5, 2, 99)
            send(6, 2)
            await_condition(lambda: len(read_events(events)) >= 8, "new controller's complete click")
            assert len(read_events(events)) == 8, read_events(events)
            if outer:
                # Ask a real outer WM to focus an unrelated top level while the contact is held.
                send(3, 2, 45, 14000, 25000)
                send(6, 2)
                await_condition(lambda: len(read_events(events)) == 9, "active gesture")
                host_window = subprocess.Popen([*client, "outside"], env={**os.environ, "GDK_BACKEND":"x11"})
                try:
                    await_condition(lambda: len(read_events(events)) == 10, "losing focus cancels the gesture")
                    assert read_events(events)[-1][0] in ("GDK_TOUCH_CANCEL", "GDK_TOUCH_END")
                    send(4, 2, 45, 15000, 25000)
                    send(5, 2, 45)
                    send(6, 2)
                    send(3, 1, 22, 14000, 25000)  # already retired before the focus loss
                    send(6, 1)
                    time.sleep(.2)
                    assert len(read_events(events)) == 10
                    focus = lambda: subprocess.check_output(["xprop", "-root", "_NET_ACTIVE_WINDOW"])
                    outside_focus = focus()
                    send(3, 2, 46, 14000, 25000)
                    send(6, 2)
                    send(5, 2, 46)
                    send(6, 2)
                    await_condition(lambda: len(read_events(events)) == 12, "same activation tap delivered")
                    assert [row[0] for row in read_events(events)[-2:]] == ["GDK_TOUCH_BEGIN", "GDK_TOUCH_END"]
                    assert focus() != outside_focus, "WM did not return the managed window to the front"
                    assert not read_events(d / "outside.events")
                    assert not read_events(d / "outside.devices")
                finally:
                    host_window.terminate()
                    host_window.wait(timeout=5)
            devices = d / "owner.devices"
            before = len(read_events(devices))
            send(9, 2, 0, 26000, 26000)
            send(11, 2, 272, 1)
            send(11, 2, 272, 0)
            send(10, 2, 0, 7, 4)
            send(12, 2, 0, 0, 120)
            send(13, 2, 42, 1)  # Shift remains depressed across touch-only cancellation.
            send(14, 2)
            send(13, 2, 30, 1)
            send(7, 2)  # Reset must release A and Shift to that client.
            def delivered():
                rows = read_events(devices)[before:]
                names = {r[0] for r in rows}
                return {"GDK_BUTTON_PRESS", "GDK_BUTTON_RELEASE", "GDK_SCROLL", "GDK_KEY_RELEASE"} <= names and any(
                    n == "GDK_KEY_PRESS" and key == ord("A") and (flags & 1) for n, key, flags in rows)
            await_condition(delivered, lambda: (backend, "key/button/scroll", read_events(devices)[before:]))
            contacts_before = len(read_events(events))
            send(3, 2, 42, 14000, 25000)  # A cancelled generation cannot reclaim the display.
            send(6, 2)
            # Exercise the standard GTK Unicode compose sequence on the private seat.
            # These are the evdev key codes of Ctrl+Shift+U, 4e2d, Enter.
            text = d / "owner.text"
            previous = text.read_text() if text.exists() else ""
            send(2, 3)
            for key, down in [(29, 1), (42, 1), (22, 1), (22, 0), (42, 0), (29, 0)]:
                send(13, 3, key, down)
            for key in [5, 18, 3, 32, 28]:
                send(13, 3, key, 1)
                send(13, 3, key, 0)
            await_condition(lambda: text.exists() and text.read_text() == previous + "中",
                            lambda: (backend, "GTK entry Unicode result", text.read_text() if text.exists() else None))
            assert len(read_events(events)) == contacts_before, "retired generation delivered a touch"
            assert not (d / "foreign.text").exists(), "foreign application received text"
            assert not read_events(d / "foreign.events"), "foreign application received touch"
            assert not read_events(d / "foreign.devices"), "foreign application received keyboard/pointer"
        finally:
            local.close()
            if foreign and foreign.poll() is None:
                foreign.terminate()
                foreign.wait(timeout=5)
            assert process.wait(timeout=7) == 0, "supervisor disconnect did not close cleanly"
        print(backend, "native touch, private pointer/keyboard, reset, stale generation and foreign-window exclusion passed", flush=True)


def verify_signal_exit(binary):
    for stop_signal in (signal.SIGTERM, signal.SIGINT):
        with tempfile.TemporaryDirectory() as temp:
            env = dict(os.environ, WLR_BACKENDS="headless", WLR_RENDERER="pixman",
                       WLR_HEADLESS_OUTPUTS="1", XDG_RUNTIME_DIR=temp)
            local, peer = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
            with local, peer:
                local.settimeout(7)
                args = [binary, "--input-fd", str(peer.fileno()), "--", "sleep", "60"]
                process = subprocess.Popen(args, env=env, pass_fds=(peer.fileno(),))
                try:
                    peer.close()
                    assert local.recv(24) == PACKET.pack(MAGIC, 1, 15, 0, 0, 0, 0, 0), "seat did not start"
                    process.send_signal(stop_signal)
                    assert process.wait(timeout=7) == 0, f"{stop_signal.name} did not close the compositor cleanly"
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait()
    print("SIGTERM and SIGINT closed the managed display cleanly", flush=True)


def verify_missing_x11_output(binary):
    with tempfile.TemporaryDirectory() as temp:
        marker = Path(temp) / "application-started"
        env = dict(os.environ, WLR_BACKENDS="x11", WLR_X11_OUTPUTS="0", XDG_RUNTIME_DIR=temp)
        local, peer = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        with local, peer:
            local.settimeout(3)
            result = subprocess.run(
                [binary, "--input-fd", str(peer.fileno()), "--", "touch", str(marker)],
                env=env, pass_fds=(peer.fileno(),), capture_output=True, timeout=8)
            assert result.returncode == 1 and not marker.exists(), result.stderr
            assert b"No initialized display output" in result.stderr, result.stderr
            peer.close()
            assert local.recv(24) == b"", "failed display published readiness"
    print("unavailable X11 output rejected before client launch", flush=True)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--client":
        gtk_client(Path(sys.argv[2]), sys.argv[3])
    elif len(sys.argv) == 3 and sys.argv[1] == "--outer":
        verify_missing_x11_output(str(Path(sys.argv[2]).resolve()))
        verify(str(Path(sys.argv[2]).resolve()), "wayland", outer=True)
    elif len(sys.argv) == 2:
        verify_signal_exit(str(Path(sys.argv[1]).resolve()))
        for client_backend in ("wayland", "x11"):
            verify(str(Path(sys.argv[1]).resolve()), client_backend)
    else:
        raise SystemExit("Usage: /usr/bin/python3 accept.py /path/to/stream-kit-managed-display")
