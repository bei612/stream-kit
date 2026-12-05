"""Keep the browser and local projection owned by their Sunshine process."""

from contextlib import ExitStack
import os
from pathlib import Path
import selectors
import signal
import subprocess
import sys
import time


def stop_child(child: subprocess.Popen) -> int:
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=4)
        except subprocess.TimeoutExpired:
            child.kill()
    return child.wait()


def projection_command() -> list[str] | None:
    directory = Path(__file__).resolve().parent
    try:
        connector = (directory / "presentation-output").read_text().strip()
    except FileNotFoundError:
        return None
    except OSError as error:
        print(f"Local projection unavailable: {error}", file=sys.stderr)
        return None
    if not connector:
        return None
    return [sys.executable, str(directory / "project-to-display.py"), connector]


def wait_for_browser_exit(selector: selectors.BaseSelector) -> None:
    projection = projection_command()
    if projection is None:
        selector.select()
        return

    retry_delay = 1
    while not selector.select(0):
        started_at = time.monotonic()
        try:
            child = subprocess.Popen(projection)
        except OSError as error:
            print(f"Local projection unavailable: {error}", file=sys.stderr)
        else:
            with ExitStack() as cleanup:
                cleanup.callback(stop_child, child)
                projector = os.pidfd_open(child.pid)
                cleanup.callback(os.close, projector)
                selector.register(projector, selectors.EVENT_READ)
                cleanup.callback(selector.unregister, projector)
                # The other descriptors belong to the browser, encoder or a
                # stop signal. Any one of them ends the whole launch.
                if any(key.fd != projector for key, _ in selector.select()):
                    return
            if time.monotonic() - started_at >= 30:
                retry_delay = 1

        if selector.select(retry_delay):
            return
        retry_delay = min(30, retry_delay * 2)


def run_browser(expected_encoder: str, command: list[str]) -> int:
    """Run the browser until it, its encoder, or this launcher stops."""
    encoder_pid = os.getppid()
    with ExitStack() as cleanup:
        selector = cleanup.enter_context(selectors.DefaultSelector())
        wake_read, wake_write = os.pipe2(os.O_NONBLOCK | os.O_CLOEXEC)
        cleanup.callback(os.close, wake_read)
        cleanup.callback(os.close, wake_write)
        cleanup.callback(signal.set_wakeup_fd, signal.set_wakeup_fd(wake_write))
        stop_requested = False

        def request_stop(_signal, _frame):
            nonlocal stop_requested
            stop_requested = True

        for stop_signal in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            previous = signal.signal(stop_signal, request_stop)
            cleanup.callback(signal.signal, stop_signal, previous)
        selector.register(wake_read, selectors.EVENT_READ)
        encoder = os.pidfd_open(encoder_pid)
        cleanup.callback(os.close, encoder)
        actual_encoder = Path(f"/proc/{encoder_pid}/exe").resolve(strict=True)
        if os.getppid() != encoder_pid or actual_encoder != Path(expected_encoder).resolve(strict=True):
            raise RuntimeError("The browser was not launched by the expected encoder")
        selector.register(encoder, selectors.EVENT_READ)
        if stop_requested or selector.select(0):
            return 0
        child = subprocess.Popen(command)
        try:
            browser = os.pidfd_open(child.pid)
            cleanup.callback(os.close, browser)
            selector.register(browser, selectors.EVENT_READ)
            wait_for_browser_exit(selector)
        finally:
            status = stop_child(child)
        if stop_requested:
            return 0
        return status if status >= 0 else 128 - status


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("Expected the encoder executable and browser command")
    raise SystemExit(run_browser(sys.argv[1], sys.argv[2:]))
