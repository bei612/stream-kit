"""Mirror only the enrolled application program bus to its physical display."""
import json
import os
from pathlib import Path
from select import select
import signal
import subprocess
from time import monotonic
from typing import NamedTuple


class PhysicalOutput(NamedTuple):
    name: str
    serial: str
    connector: str


def tunnel_configuration(site, output):
    # The tunnel's target selects the private Pulse source. The stream's target
    # selects the current generation of the local PipeWire output.
    return f"""
context.spa-libs = {{ audio.convert.* = audioconvert/libspa-audioconvert support.* = support/libspa-support }}
context.modules = [
  {{ name = libpipewire-module-rt flags = [ ifexists nofail ] }}
  {{ name = libpipewire-module-protocol-native }}
  {{ name = libpipewire-module-client-node }}
  {{ name = libpipewire-module-adapter }}
  {{ name = libpipewire-module-pulse-tunnel args = {{
      tunnel.mode = source
      pulse.server.address = {json.dumps("unix:" + site["pulse_socket"])}
      target.object = {json.dumps(site["program_monitor"])}
      pulse.latency = 80
      audio.rate = 48000
      audio.channels = 2
      audio.position = [ FL FR ]
      stream.props = {{
        media.class = Stream/Output/Audio
        node.name = stream-kit-display-program
        node.description = "Stream Kit display program"
        target.object = {json.dumps(output.serial)}
        node.dont-reconnect = true
        channelmix.upmix = false
        channelmix.mix-lfe = false
      }}
  }} }}
]
"""


def hdmi_connector(sink):
    connector = sink["active_port"]
    channels = set(sink["channel_map"].split(","))
    if not {"front-left", "front-right"} <= channels:
        return None
    if any(port["name"] == connector and port["type"] == "HDMI"
           and port["availability"] == "available" for port in sink["ports"]):
        return connector
    return None


def configured_connector(cards, sink_name):
    """Find the connector declared for an ALSA sink profile even while inactive."""
    matches = set()
    for card in cards:
        family = card["name"].removeprefix("alsa_card.")
        prefix = f"alsa_output.{family}."
        path = card["properties"].get("device.bus_path")
        if not sink_name.startswith(prefix) or not path:
            continue
        output_profile = "output:" + sink_name.removeprefix(prefix)
        for name, port in card["ports"].items():
            if port["type"] == "HDMI" and any(
                output_profile in profile.split("+") for profile in port["profiles"]
            ):
                matches.add((path, name))
    if len(matches) == 1:
        return matches.pop()
    return None


def physical_output(sinks, cards, target):
    configured = configured_connector(cards, target)
    aliases = []
    for sink in sinks:
        connector = hdmi_connector(sink)
        if not connector:
            continue
        properties = sink["properties"]
        identity = (properties.get("device.bus_path"), connector)
        output = PhysicalOutput(sink["name"], properties.get("object.serial", sink["name"]), connector)
        if output.name == target and (configured is None or identity == configured):
            return output
        if identity == configured:
            aliases.append(output)
    if len(aliases) == 1:
        return aliases[0]
    return None


def read_topology(kind):
    return json.loads(subprocess.check_output(["pactl", "-f", "json", "list", kind], timeout=2))


def attach(site, output):
    config = Path(os.environ["RUNTIME_DIRECTORY"]) / "program.conf"
    config.write_text(tunnel_configuration(site, output))
    return subprocess.Popen(["pipewire", "-c", str(config)], env={**os.environ, "PULSE_COOKIE": site["pulse_cookie"]})


def stop(process):
    process.terminate()
    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def run(site):
    if (not site["program_monitor"].endswith(".monitor") or not site["output_sink"]
            or not all(Path(site[k]).is_absolute() for k in ("pulse_socket", "pulse_cookie"))):
        raise ValueError("Expected a program monitor, physical sink and absolute Pulse paths")
    route = None
    routed_output = None
    stop_deadline = None
    with subprocess.Popen(["pactl", "subscribe"], stdout=subprocess.PIPE, bufsize=0,
                          env={**os.environ, "LC_ALL": "C"}) as events:
        signal.signal(signal.SIGTERM, lambda *_: events.terminate())
        pending = b""
        refresh = True
        rescan_at = 0
        try:
            # Subscribe before the first read so a change during setup is retained.
            while events.poll() is None:
                now = monotonic()
                if route and route.poll() is not None:
                    route = None
                    stop_deadline = None
                    refresh = True
                if stop_deadline is not None and now >= stop_deadline:
                    route.kill()
                if refresh or now >= rescan_at:
                    try:
                        sinks = read_topology("sinks")
                        cards = read_topology("cards")
                    except (subprocess.SubprocessError, json.JSONDecodeError):
                        # The Pulse server can briefly disappear during device reconfiguration.
                        refresh = True
                    else:
                        refresh = False
                        # Also recover if a change landed before pactl subscribed.
                        rescan_at = now + 15
                        output = physical_output(sinks, cards, site["output_sink"])
                        if route and output != routed_output and stop_deadline is None:
                            # Reap on a later iteration so a flap cannot block Pulse events.
                            route.terminate()
                            stop_deadline = monotonic() + 1
                        if output and route is None:
                            route = attach(site, output)
                            routed_output = output
                if not select([events.stdout], [], [], 1)[0]:
                    continue
                chunk = events.stdout.read(4096)
                if not chunk:
                    break
                *lines, pending = (pending + chunk).split(b"\n")
                if any(token in line for line in lines for token in (b" on sink #", b" on card #", b" on server #")):
                    refresh = True
        finally:
            if route:
                stop(route)


if __name__ == "__main__":
    config_home = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    run(json.loads((config_home / "stream-kit" / "display-audio.json").read_text()))
