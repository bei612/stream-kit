import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location(
    "display_program_audio", Path(__file__).with_name("display-program-audio.py")
)
audio = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audio)

FAMILY = "pci-0000_01_00.1"
BUS_PATH = "pci-0000:01:00.1"
SELECTED = f"alsa_output.{FAMILY}.hdmi-stereo"


def card():
    return {
        "name": f"alsa_card.{FAMILY}",
        "properties": {"device.bus_path": BUS_PATH},
        "ports": {
            "hdmi-output-0": {
                "type": "HDMI",
                "profiles": ["output:hdmi-stereo+input:analog-stereo", "output:hdmi-surround71"],
            },
            "hdmi-output-1": {"type": "HDMI", "profiles": ["output:hdmi-stereo-extra1"]},
        },
    }


def sink(name, serial, connector="hdmi-output-0", availability="available", bus=BUS_PATH):
    return {
        "name": name,
        "properties": {"device.bus_path": bus, "object.serial": serial},
        "active_port": connector,
        "channel_map": "front-left,front-right,rear-left,rear-right,front-center,lfe,side-left,side-right",
        "ports": [{"name": connector, "type": "HDMI", "availability": availability}],
    }


def randr_output(connector, monitor, *, primary=False, active=True):
    if not active:
        return f"{connector} connected (normal left inverted right x axis y axis)\n"
    header = f"{connector} connected{' primary' if primary else ''} 1920x1080+0+0\n"
    if not monitor:
        return header
    edid = bytearray(128)
    edid[:8] = bytes.fromhex("00ffffffffffff00")
    edid[54:72] = b"\0\0\0\xfc\0" + (monitor.encode() + b"\n").ljust(13, b" ")
    edid[127] = -sum(edid) % 256
    return header + "\tEDID:\n" + "".join(f"\t\t{edid[i:i+16].hex()}\n" for i in range(0, 128, 16))


def label_port(card, connector, monitor):
    card["ports"][connector]["properties"] = {"device.product.name": monitor}


class DisplayProgramAudioTest(unittest.TestCase):
    def setUp(self):
        self.alias = sink(f"alsa_output.{FAMILY}.hdmi-surround71", "19656")

    def test_prefers_active_exact_profile(self):
        exact = sink(SELECTED, "103")
        output = audio.physical_output([self.alias, exact], [card()], SELECTED)
        self.assertEqual(output, (SELECTED, "103", "hdmi-output-0"))

    def test_follows_profile_change_on_same_connector_and_preserves_front_channels(self):
        missing = sink(SELECTED, "103", availability="not available")
        output = audio.physical_output([missing, self.alias], [card()], SELECTED)
        self.assertEqual(output, (self.alias["name"], "19656", "hdmi-output-0"))
        config = audio.tunnel_configuration(
            {"pulse_socket": "/run/field/pulse", "program_monitor": "program.monitor"}, output
        )
        self.assertIn('target.object = "program.monitor"', config)
        self.assertIn('target.object = "19656"', config)
        self.assertIn("audio.position = [ FL FR ]", config)
        self.assertIn("node.dont-reconnect = true", config)
        self.assertIn("channelmix.upmix = false", config)

    def test_recognizes_recreated_output_even_if_its_name_stays_the_same(self):
        previous = audio.physical_output([self.alias], [card()], SELECTED)
        self.alias["properties"]["object.serial"] = "21012"
        recreated = audio.physical_output([self.alias], [card()], SELECTED)
        self.assertNotEqual(previous, recreated)

    def test_does_not_route_to_other_hardware_ports_or_missing_front_channels(self):
        other_card = sink("alsa_output.other.hdmi-stereo", "200", bus="pci-0000:80:1f.3")
        other_port = sink(f"alsa_output.{FAMILY}.hdmi-stereo-extra1", "201", "hdmi-output-1")
        self.alias["channel_map"] = "mono"
        self.assertIsNone(audio.physical_output([other_card, other_port, self.alias], [card()], SELECTED))

    def test_never_guesses_between_equally_eligible_aliases(self):
        second = sink(f"alsa_output.{FAMILY}.hdmi-surround", "200")
        self.assertIsNone(audio.physical_output([self.alias, second], [card()], SELECTED))

    def test_follows_the_physical_primary_when_the_screen_and_connector_change(self):
        first_display = randr_output("HDMI-1-0", "Screen 1", primary=True)
        display = audio.active_display(first_display + randr_output("Virtual-2-1", "Maintenance"))
        first = card()
        label_port(first, "hdmi-output-0", "Screen 1")
        self.assertEqual(display, ("HDMI-1-0", "Screen 1", None))
        self.assertEqual(audio.display_output([self.alias], [first], display).serial, "19656")

        second_display = randr_output("DP-1-0", "Screen 2", primary=True)
        display = audio.active_display(second_display + randr_output("HDMI-1-0", "Screen 1"))
        label_port(first, "hdmi-output-1", "Screen 2")
        second = sink(f"alsa_output.{FAMILY}.hdmi-stereo-extra1", "19700", "hdmi-output-1")
        self.assertEqual(audio.display_output([self.alias, second], [first], display).serial, "19700")

    def test_silent_primary_and_maintenance_display_never_route_into_another_sink(self):
        capable = randr_output("HDMI-1-0", "Speakers")
        silent = randr_output("DP-2-0", "Silent", primary=True)
        maintenance = randr_output("Virtual-2-1", "Maintenance", primary=True)
        integrated = randr_output("eDP-1", "Panel", primary=True)
        first = card()
        label_port(first, "hdmi-output-0", "Speakers")
        analog = sink("alsa_output.other.analog-stereo", "19700", "analog-output-speaker")
        analog["ports"][0]["type"] = "Speaker"
        self.assertIsNone(audio.display_output([self.alias, analog], [first], audio.active_display(silent + capable)))
        self.assertIsNone(audio.active_display(maintenance + randr_output("HDMI-1-0", "", active=False)))
        self.assertIsNone(audio.active_display(integrated + capable))
        self.assertIsNone(audio.display_output([analog], [first], audio.active_display(maintenance + capable)))

    def test_ambiguous_active_ports_do_not_receive_program_audio(self):
        display = audio.active_display(randr_output("HDMI-1-0", "Identical", primary=True))
        first = card()
        label_port(first, "hdmi-output-0", "Identical")
        label_port(first, "hdmi-output-1", "Identical")
        second = sink(f"alsa_output.{FAMILY}.hdmi-stereo-extra1", "19700", "hdmi-output-1")
        self.assertIsNone(audio.display_output([self.alias, second], [first], display))

    def test_identical_monitors_on_separate_gpus_follow_the_physical_connector(self):
        first, second = card(), card()
        second_slot = "pci-0000:02:00.1"
        second["properties"]["device.bus_path"] = second_slot
        label_port(first, "hdmi-output-0", "Identical")
        label_port(second, "hdmi-output-0", "Identical")
        same_model = sink("alsa_output.pci-0000_02_00.1.hdmi-stereo", "19700", bus=second_slot)
        randr = randr_output("DP-1", "Identical", primary=True) + "\tCONNECTOR_ID: 7\n"
        display = audio.active_display(randr, lambda cid: "0000:02:00" if cid == "7" else None)
        self.assertEqual(audio.display_output([self.alias, same_model], [first, second], display).serial, "19700")
        self.assertIsNone(audio.display_output([self.alias], [first, second], display))

    def test_explicit_connector_association_resolves_identical_ports_and_absent_edid(self):
        first = card()
        label_port(first, "hdmi-output-0", "Identical")
        label_port(first, "hdmi-output-1", "Identical")
        second = sink(f"alsa_output.{FAMILY}.hdmi-stereo-extra1", "19700", "hdmi-output-1")
        display = audio.active_display(randr_output("DP-1", "", primary=True))
        outputs = {"DP-1": second["name"]}
        self.assertEqual(audio.display_output([self.alias, second], [first], display, outputs).serial, "19700")
        self.assertIsNone(audio.display_output([self.alias], [first], display, outputs))


if __name__ == "__main__":
    unittest.main()
