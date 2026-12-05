"""Present the managed application's isolated X11 display on a configured local output."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile


def desktop_environment():
    result = subprocess.run(
        ['systemctl', '--user', 'show-environment'],
        check=True, capture_output=True, text=True, timeout=3,
    )
    keys = {'DISPLAY', 'XAUTHORITY'}
    return {key: value for line in result.stdout.splitlines() if '=' in line
            for key, value in [line.split('=', 1)] if key in keys}


@contextmanager
def projection_environment():
    source = os.environ['DISPLAY']
    source_auth = os.environ['XAUTHORITY']
    desktop = desktop_environment()
    output = desktop['DISPLAY']
    if source == output or any(not re.fullmatch(r':[0-9]+', name) for name in (source, output)):
        raise ValueError('Projection requires two separate local X11 displays')
    with tempfile.TemporaryDirectory(prefix='stream-kit-project-', dir=os.environ['XDG_RUNTIME_DIR']) as directory:
        authorization = Path(directory) / 'Xauthority'
        authorization.touch(mode=0o600)
        for name, auth_file in ((source, source_auth), (output, desktop['XAUTHORITY'])):
            extracted = subprocess.run(
                ['xauth', '-q', '-f', auth_file, 'nextract', '-', name],
                check=True, capture_output=True, timeout=3,
            ).stdout
            if not extracted.strip():
                raise ValueError('Projection could not authenticate a display')
            subprocess.run(
                ['xauth', '-q', '-f', str(authorization), 'nmerge', '-'],
                input=extracted, check=True, capture_output=True, timeout=3,
            )
        os.environ.update(DISPLAY=output, XAUTHORITY=str(authorization), GDK_BACKEND='x11')
        yield source


def present(source, connector):
    import gi
    for lib, version in (('Gtk', '3.0'), ('Gdk', '3.0'), ('GdkX11', '3.0'), ('Gst', '1.0')):
        gi.require_version(lib, version)
    from gi.repository import Gdk, GdkPixbuf, GdkX11, GLib, Gst, Gtk

    Gst.init(None)
    display = Gdk.Display.get_default()
    if not isinstance(display, GdkX11.X11Display):
        raise ValueError('Projection requires an active X11 desktop')

    frame = Gtk.Image()
    window = Gtk.Window(title='Stream Kit')
    window.set_decorated(False)
    window.add(frame)
    window.connect('destroy', Gtk.main_quit)

    pipeline = Gst.parse_launch(
        f'ximagesrc display-name={source} show-pointer=false use-damage=true '
        '! video/x-raw,width=1920,height=1080,framerate=30/1 '
        '! queue max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream '
        '! videoconvert ! video/x-raw,format=RGB '
        '! appsink name=presentation sync=false max-buffers=1 drop=true'
    )
    sink = pipeline.get_by_name('presentation')
    selected_output = None
    retry_at = 0

    def stop():
        nonlocal selected_output
        window.hide()
        pipeline.set_state(Gst.State.NULL)
        frame.clear()
        selected_output = None

    def select_output():
        matches = [
            (index, display.get_monitor(index)) for index in range(display.get_n_monitors())
            if display.get_monitor(index).get_model() == connector
        ]
        if len(matches) != 1:
            return None
        index, monitor = matches[0]
        geometry = monitor.get_geometry()
        if (geometry.width, geometry.height) != (1920, 1080):
            return None
        return index, monitor

    def reconcile():
        nonlocal selected_output
        target = select_output()
        if selected_output == target or GLib.get_monotonic_time() < retry_at:
            return GLib.SOURCE_CONTINUE
        stop()
        if target is not None and pipeline.set_state(Gst.State.PLAYING) != Gst.StateChangeReturn.FAILURE:
            selected_output = target
        return GLib.SOURCE_CONTINUE

    def present_mapped_window():
        if window.get_mapped() and selected_output is not None:
            window.set_keep_above(True)
            window.present_with_time(GdkX11.x11_get_server_time(window.get_window()))
        return GLib.SOURCE_REMOVE

    def update_frame():
        if selected_output is None:
            return GLib.SOURCE_CONTINUE
        sample = sink.emit('try-pull-sample', 0)
        if sample is None:
            return GLib.SOURCE_CONTINUE
        buffer = sample.get_buffer()
        payload = buffer.extract_dup(0, buffer.get_size())
        width, height = 1920, 1080
        stride = len(payload) // height
        pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(
            GLib.Bytes.new(payload), GdkPixbuf.Colorspace.RGB, False, 8, width, height, stride
        )
        frame.set_from_pixbuf(pixbuf)
        if not window.get_visible():
            window.fullscreen_on_monitor(window.get_screen(), selected_output[0])
            window.show_all()
            GLib.idle_add(present_mapped_window)
        return GLib.SOURCE_CONTINUE

    def handle_message(_bus, message):
        nonlocal retry_at
        if message.type in (Gst.MessageType.ERROR, Gst.MessageType.EOS):
            stop()
            retry_at = GLib.get_monotonic_time() + 2_000_000

    def quit_projection():
        Gtk.main_quit()
        return GLib.SOURCE_REMOVE

    bus = pipeline.get_bus()
    bus.add_signal_watch()
    bus.connect('message', handle_message)
    for stop_signal in (signal.SIGTERM, signal.SIGINT):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, stop_signal, quit_projection)
    GLib.timeout_add(750, reconcile)
    GLib.timeout_add(33, update_frame)
    try:
        reconcile()
        Gtk.main()
    finally:
        stop()
        bus.remove_signal_watch()


if __name__ == '__main__':
    if len(sys.argv) != 2 or not sys.argv[1].strip():
        raise SystemExit('Expected one configured connector')
    try:
        with projection_environment() as source:
            present(source, sys.argv[1])
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(f'Local projection unavailable: {error}') from None
