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


if __name__ == "__main__":
    unittest.main()
