from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import unittest
from unittest.mock import Mock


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


class ManagedPresentationTests(unittest.TestCase):
    def setUp(self):
        self.mode = mode(1920, 1080, current=True)
        self.hdmi = monitor("HDMI-4", self.mode)
        self.maintenance = [monitor("Virtual-2-1", self.mode), monitor("Virtual-2-2", self.mode)]
        self.monitors = [*self.maintenance, self.hdmi]
        self.idle = self.logical(self.maintenance)
        self.presenting = self.logical([self.hdmi, *self.maintenance])
        self.state = Mock(return_value=(10, self.monitors, self.idle, {"renderer": "xrandr"}))
        self.apply = Mock()
        glib = Mock(Error=RuntimeError, SOURCE_REMOVE=False)
        self.policy = layout.ManagedPresentation(Mock(), glib, Mock(), "/installed/compositor",
                                                  self.state, self.outputs, self.apply)
        self.policy.trusted_sender = Mock(return_value=True)

    def logical(self, monitors):
        return [(0, 0, 1.0, 0, True, [spec for spec, _, _ in monitors], {})]

    def outputs(self):
        serial, monitors, groups, _ = self.state.return_value
        active = [spec[0] for group in groups for spec in group[5]]
        return serial, [(0, 0, 0 if spec[0] in active else -1, [], spec[0],
                         {"primary": spec[0] == active[0]}) for spec, _, _ in monitors]

    def request(self, active, sender=":1.30"):
        reply = Mock()
        self.policy.request(None, sender, None, None, None, Mock(unpack=lambda: (active,)), reply)
        return reply

    def test_startup_hides_connected_physical_and_keeps_both_maintenance_outputs(self):
        self.state.return_value = (10, self.monitors, self.presenting, {"renderer": "xrandr"})
        self.policy.reconcile()
        names = [output[0] for output in self.apply.call_args.args[1][0][5]]
        self.assertEqual(names, ["Virtual-2-1", "Virtual-2-2"])

    def test_lease_waits_for_real_layout_and_tracks_replacement_connector(self):
        reply = self.request(True)
        reply.return_value.assert_not_called()
        self.assertEqual(self.apply.call_args.args[1][0][5][0][0], "HDMI-4")
        self.state.return_value = (11, self.monitors, self.presenting, {"renderer": "xrandr"})
        self.policy.reconcile()
        reply.return_value.assert_called_once_with(None)
        dp = monitor("DP-7", self.mode)
        self.state.return_value = (12, [dp, *self.maintenance], self.idle, {"renderer": "xrandr"})
        self.policy.reconcile()
        self.assertEqual(self.apply.call_args.args[1][0][5][0][0], "DP-7")
        blocked = self.request(False, sender=":1.71")
        self.assertEqual(blocked.return_dbus_error.call_args.args[0], layout.PRESENTATION + ".Busy")

    def test_stop_cannot_ack_stale_idle_during_an_inflight_enable(self):
        on = self.request(True)
        off = self.request(False)
        on.return_dbus_error.assert_called_once()
        off.return_value.assert_not_called()
        self.assertEqual(self.apply.call_count, 1)
        self.state.return_value = (11, self.monitors, self.presenting, {"renderer": "xrandr"})
        self.policy.reconcile()
        self.assertEqual(self.apply.call_count, 2)
        off.return_value.assert_not_called()
        self.state.return_value = (12, self.monitors, self.idle, {"renderer": "xrandr"})
        self.policy.reconcile()
        off.return_value.assert_called_once_with(None)
        self.assertIsNone(self.policy.owner)

    def test_idle_maintenance_outputs_with_disjoint_modes_stay_usable(self):
        other = monitor("VKMS-3", mode(1280, 720))
        groups = layout.managed_layout([self.hdmi, self.maintenance[0], other], [], False)
        self.assertEqual([(row[0], row[4], row[5][0][0]) for row in groups],
                         [(0, True, "Virtual-2-1"), (1920, False, "VKMS-3")])

    def test_close_waits_for_xrandr_output_assignments(self):
        serial, assigned = self.outputs()
        stale = [tuple([*output[:2], 1, *output[3:]]) for output in assigned]
        self.policy.read_outputs = Mock(return_value=(serial, stale))
        reply = self.request(False)
        reply.return_value.assert_not_called()
        self.policy.read_outputs.return_value = serial, assigned
        self.policy.reconcile()
        reply.return_value.assert_called_once_with(None)

    def test_peer_loss_restores_maintenance_and_incompatible_hotplug_uses_physical_mode(self):
        self.state.return_value = (10, self.monitors, self.presenting, {"renderer": "xrandr"})
        self.request(True)
        self.policy.owner_changed(None, None, None, None, None, Mock(unpack=lambda: (":1.30", ":1.30", "")))
        self.assertFalse(self.policy.active)
        self.assertEqual(len(self.apply.call_args.args[1][0][5]), 2)
        self.state.return_value = (11, self.monitors, self.idle, {"renderer": "xrandr"})
        self.policy.reconcile()
        incompatible = monitor("DP-1", mode(1280, 720, current=True))
        self.state.return_value = (12, [incompatible, *self.maintenance],
                                   self.logical([incompatible]), {"renderer": "xrandr"})
        reply = self.request(True)
        reply.return_value.assert_called_once_with(None)
        reply.return_dbus_error.assert_not_called()
        self.assertTrue(self.policy.active)
        stop = self.request(False)
        stop.return_value.assert_not_called()
        self.assertEqual(len(self.apply.call_args.args[1][0][5]), 2)

    def test_unconnected_maintenance_outputs_do_not_force_a_smaller_physical_mode(self):
        hdmi = monitor("HDMI-4", mode(1280, 720), mode(2560, 1440, preferred=True))
        groups = layout.managed_layout([*self.maintenance, hdmi], [], True)
        self.assertEqual(groups[0][5], [("HDMI-4", "2560x1440@60.0", {})])

    def test_incompatible_secondary_physical_preserves_compatible_maintenance_mirrors(self):
        other = monitor("DP-1", mode(1280, 720, current=True))
        desired = layout.managed_layout([other, *self.monitors], self.presenting, True)
        self.assertEqual([output[0] for output in desired[0][5]], ["HDMI-4", "Virtual-2-1", "Virtual-2-2"])

    def test_untrusted_peer_and_missing_maintenance_never_report_success(self):
        self.policy.trusted_sender.return_value = False
        reply = self.request(True)
        self.assertEqual(reply.return_dbus_error.call_args.args[0], layout.PRESENTATION + ".AccessDenied")
        self.apply.assert_not_called()
        self.policy.trusted_sender.return_value = True
        self.state.return_value = (10, [self.hdmi], self.logical([self.hdmi]), {"renderer": "xrandr"})
        reply = self.request(False)
        self.assertEqual(reply.return_dbus_error.call_args.args[0], layout.PRESENTATION + ".LayoutFailed")
        self.apply.assert_not_called()


if __name__ == "__main__":
    unittest.main()
