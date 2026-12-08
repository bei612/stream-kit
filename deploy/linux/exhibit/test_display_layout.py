from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest


spec = spec_from_file_location("display_layout", Path(__file__).with_name("display-layout.py"))
layout = module_from_spec(spec)
spec.loader.exec_module(layout)


def mode(width, height, rate=60.0, current=False, preferred=False):
    return (f"{width}x{height}@{rate}", width, height, rate, 1.0, [1.0],
            {"is-current": current, "is-preferred": preferred})


def monitor(connector, *modes):
    return (connector, "", "", ""), modes, {}


def current_group(connector, mode_id, *, x=0, primary=False):
    return (x, 0, 1.0, 0, primary, [(connector, mode_id, {})])


class DisplayLayoutTests(unittest.TestCase):
    def setUp(self):
        self.virtual_mode = mode(1920, 1080, current=True)
        self.virtual = monitor("Virtual-2-1", self.virtual_mode)
        self.virtual_layout = [current_group("Virtual-2-1", self.virtual_mode[0], primary=True)]

    def test_late_physical_display_is_first_regardless_of_model_and_connector(self):
        self.assertIsNone(layout.mirror_layout([self.virtual], self.virtual_layout))
        for connector in ("HDMI-1-0", "HDMI-A-5", "DP-4-1", "DisplayPort-2"):
            with self.subTest(connector=connector):
                physical_mode = mode(1920, 1080, rate=119.879)
                physical = monitor(connector, mode(2560, 1440, preferred=True), physical_mode)
                self.assertEqual(layout.mirror_layout([self.virtual, physical], self.virtual_layout),
                                 [(0, 0, 1.0, 0, True, [(connector, physical_mode[0], {}),
                                                        ("Virtual-2-1", self.virtual_mode[0], {})])])
        self.assertIsNone(layout.mirror_layout([], []))

    def test_existing_physical_primary_is_preferred_when_several_are_connected(self):
        dp = monitor("DP-1", self.virtual_mode)
        hdmi = monitor("HDMI-1", self.virtual_mode)
        current = [current_group("DP-1", self.virtual_mode[0], primary=True)]
        outputs = layout.mirror_layout([self.virtual, hdmi, dp], current)[0][5]
        self.assertEqual([output[0] for output in outputs], ["DP-1", "Virtual-2-1", "HDMI-1"])

    def test_uses_a_common_mode_and_leaves_active_virtual_available_without_physical(self):
        other_mode = mode(1280, 720, current=True)
        physical = monitor("DP-1", other_mode)
        alternate_virtual = monitor("Virtual-2-1", self.virtual_mode, other_mode)
        mirrored = layout.mirror_layout([alternate_virtual, physical], self.virtual_layout)
        self.assertEqual([output[1] for output in mirrored[0][5]], [other_mode[0], other_mode[0]])
        self.assertIsNone(layout.mirror_layout([alternate_virtual], self.virtual_layout))
        self.assertEqual(layout.mirror_layout([alternate_virtual], []), self.virtual_layout)

    def test_incompatible_modes_keep_desktop_arrangement_and_prefer_physical(self):
        other_mode = mode(1280, 720, current=True)
        physical = monitor("HDMI-A-2", other_mode)
        physical_group = current_group("HDMI-A-2", other_mode[0], x=1920)
        current = [*self.virtual_layout, physical_group]
        self.assertIsNone(layout.mirror_layout([self.virtual, physical], current))
        preferred = layout.prefer_physical_primary(current)
        self.assertEqual([(group[0], group[4]) for group in preferred], [(0, False), (1920, True)])
        self.assertIsNone(layout.prefer_physical_primary(preferred))
        self.assertIsNone(layout.prefer_physical_primary(self.virtual_layout))

    def test_mirror_is_stable_when_mutter_reorders_secondary_outputs(self):
        physical = ("HDMI-1", self.virtual_mode[0], {})
        virtual1 = ("Virtual-2-1", self.virtual_mode[0], {})
        virtual2 = ("Virtual-2-2", self.virtual_mode[0], {})
        desired = [(0, 0, 1.0, 0, True, [physical, virtual1, virtual2])]
        self.assertTrue(layout.same_mirror([(0, 0, 1.0, 0, True, [physical, virtual2, virtual1])], desired))
        self.assertFalse(layout.same_mirror([(0, 0, 1.0, 0, True, [virtual1, physical, virtual2])], desired))


if __name__ == "__main__":
    unittest.main()
