"""Mirror only the enrolled application program bus to its physical display."""
from itertools import chain
import json
import os
from pathlib import Path
import signal
import subprocess


def tunnel_configuration(site):
    # The tunnel's target selects the private Pulse source. The stream's target
    # selects the local PipeWire *output*. Its name also binds hotplug checks.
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
        target.object = {json.dumps(site["output_sink"])}
        node.dont-reconnect = true
      }}
  }} }}
]
"""


def physical_output_present(sinks, target):
    return any(sink["name"] == target and any(port["name"] == sink["active_port"]
               and port["availability"] == "available" for port in sink["ports"]) for sink in sinks)


def attach(site):
    config = Path(os.environ["RUNTIME_DIRECTORY"]) / "program.conf"
    config.write_text(tunnel_configuration(site))
    return subprocess.Popen(["pipewire", "-c", str(config)], env={**os.environ, "PULSE_COOKIE": site["pulse_cookie"]})


def run(site):
    if (not site["program_monitor"].endswith(".monitor") or not site["output_sink"]
            or not all(Path(site[k]).is_absolute() for k in ("pulse_socket", "pulse_cookie"))):
        raise ValueError("Expected a program monitor, physical sink and absolute Pulse paths")
    route = None
    with subprocess.Popen(["pactl", "subscribe"], stdout=subprocess.PIPE, text=True,
                          env={**os.environ, "LC_ALL": "C"}) as events:
        signal.signal(signal.SIGTERM, lambda *_: events.terminate())
        try:
            # Subscribe before the first read so a change during setup is retained.
            for line in chain((None,), events.stdout):
                if line and not any(token in line for token in (" on sink #", " on card #", " on server #")):
                    continue
                sinks = json.loads(subprocess.check_output(["pactl", "-f", "json", "list", "sinks"]))
                present = physical_output_present(sinks, site["output_sink"])
                if route and (not present or route.poll() is not None):
                    route.terminate()
                    route.wait()
                    route = None
                if present and route is None:
                    route = attach(site)
        finally:
            if route:
                route.terminate()
                route.wait()


if __name__ == "__main__":
    config_home = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config"))
    run(json.loads((config_home / "stream-kit" / "display-audio.json").read_text()))
