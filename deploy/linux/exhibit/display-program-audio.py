"""Mirror only the enrolled application program bus to its physical display."""
import json
import os
from pathlib import Path
import re
from select import select
import signal
import subprocess
from time import monotonic
from typing import NamedTuple


class PhysicalOutput(NamedTuple):
    name: str
    serial: str
    connector: str


class ActiveDisplay(NamedTuple):
    connector: str
    model: str
    gpu_slot: str | None = None


PCI_SLOT = re.compile(r"^(?:pci-)?([\da-f]{4}:[\da-f]{2}:[\da-f]{2})\.[0-7]$", re.IGNORECASE)
EXTERNAL_CONNECTOR = re.compile(r"^(?:HDMI|DP|DisplayPort)-[\w.-]+$")


def connector_gpu_slot(connector_id, drm_dir=Path("/sys/class/drm")):
    if connector_id is None:
        return None
    slots = set()
    for connector in drm_dir.glob("card*-*"):
        try:
            if (connector / "connector_id").read_text().strip() != connector_id:
                continue
            for part in reversed(connector.resolve().parts):
                if match := PCI_SLOT.fullmatch(part):
                    slots.add(match[1])
                    break
        except OSError:
            continue
    return slots.pop() if len(slots) == 1 else None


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


def edid_display_name(edid):
    if len(edid) < 128 or edid[:8] != b"\x00\xff\xff\xff\xff\xff\xff\x00" or sum(edid[:128]) % 256:
        return ""
    for start in range(54, 126, 18):
        descriptor = edid[start:start + 18]
        if descriptor.startswith(b"\x00\x00\x00\xfc\x00"):
            return descriptor[5:].decode("ascii", errors="replace").strip(" \n\r\x00")
    return ""


def active_display(randr, lookup_gpu=connector_gpu_slot):
    """Follow the primary physical screen, including NVIDIA's RandR outputs."""
    outputs = {}
    connector_ids = {}
    connector = None
    collecting = False
    for line in randr.splitlines():
        if not line[:1].isspace():
            fields = line.split()
            connector = None
            if (len(fields) > 2 and fields[1] == "connected"
                    and re.match(r"^(HDMI|DP|DisplayPort|eDP|DVI|VGA|LVDS)-", fields[0])
                    and any(re.fullmatch(r"\d+x\d+[+-]\d+[+-]\d+", item) for item in fields[2:4])):
                connector = fields[0]
                outputs[connector] = ("primary" in fields[2:4], [])
            collecting = False
        elif connector and line.strip() == "EDID:":
            collecting = True
        elif connector and (match := re.fullmatch(r"\s*CONNECTOR_ID:\s*(\d+)\s*", line)):
            connector_ids[connector] = match[1]
            collecting = False
        elif connector and collecting:
            row = line.strip()
            if re.fullmatch(r"[a-fA-F0-9]{32}", row):
                outputs[connector][1].append(row)
            else:
                collecting = False
    primary = [name for name, (is_primary, _) in outputs.items() if is_primary]
    candidates = primary or list(outputs)
    if len(candidates) != 1:
        return None
    connector = candidates[0]
    if not EXTERNAL_CONNECTOR.fullmatch(connector):
        return None
    model = edid_display_name(bytes.fromhex("".join(outputs[connector][1])))
    return ActiveDisplay(connector, model, lookup_gpu(connector_ids.get(connector)))


def display_output(sinks, cards, display, connector_sinks=None):
    if display is None:
        return None
    if explicit := (connector_sinks or {}).get(display.connector):
        return physical_output(sinks, cards, explicit)
    if not display.model:
        return None
    connectors = {
        (card["properties"].get("device.bus_path"), name)
        for card in cards
        for name, port in card["ports"].items()
        if port["type"] == "HDMI" and port.get("properties", {}).get("device.product.name") == display.model
    }
    local_hdmi = display.gpu_slot and any(
        (match := PCI_SLOT.fullmatch(card["properties"].get("device.bus_path", "")))
        and match[1] == display.gpu_slot
        and any(port["type"] == "HDMI" for port in card["ports"].values())
        for card in cards
    )
    matches = []
    for sink in sinks:
        connector = hdmi_connector(sink)
        properties = sink["properties"]
        path = properties.get("device.bus_path")
        if connector and path and sink["name"].startswith("alsa_output.") and (path, connector) in connectors:
            match = PCI_SLOT.fullmatch(path)
            if not local_hdmi or (match and match[1] == display.gpu_slot):
                matches.append(PhysicalOutput(sink["name"], properties.get("object.serial", sink["name"]), connector))
    if len(matches) == 1:
        return matches[0]
    return None


def read_display():
    try:
        return active_display(subprocess.check_output(["xrandr", "--current", "--prop"], text=True, timeout=2))
    except subprocess.SubprocessError:
        # The user service may start before the graphical login has a usable display.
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
    target = site.get("output_sink")
    connector_sinks = site.get("connector_sinks", {})
    if (not site["program_monitor"].endswith(".monitor") or (target is not None and not target)
            or not all(Path(site[k]).is_absolute() for k in ("pulse_socket", "pulse_cookie"))):
        raise ValueError("Expected a program monitor and absolute Pulse paths")
    if (not isinstance(connector_sinks, dict) or
            any(not EXTERNAL_CONNECTOR.fullmatch(name) or not isinstance(sink, str)
                or not sink.startswith("alsa_output.") for name, sink in connector_sinks.items())):
        raise ValueError("Expected physical connector names mapped to ALSA output profiles")
    route = None
    routed_output = None
    stop_deadline = None
    with subprocess.Popen(["pactl", "subscribe"], stdout=subprocess.PIPE, bufsize=0,
                          env={**os.environ, "LC_ALL": "C"}) as events:
        signal.signal(signal.SIGTERM, lambda *_: events.terminate())
        pending = b""
        refresh = True
        rescan_at = 0
        check_display_at = 0
        display = None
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
                if target is None and now >= check_display_at:
                    observed = read_display()
                    refresh = refresh or observed != display
                    display = observed
                    check_display_at = now + 2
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
                        output = (physical_output(sinks, cards, target) if target is not None
                                  else display_output(sinks, cards, display, connector_sinks))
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
