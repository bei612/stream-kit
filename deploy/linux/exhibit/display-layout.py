"""Manage GNOME exhibit outputs for mirrored or application-owned presentation."""

import os
import re
import sys


INTERFACE = "org.gnome.Mutter.DisplayConfig"
OBJECT = "/org/gnome/Mutter/DisplayConfig"
MAINTENANCE_OUTPUT = re.compile(r"^(Virtual|VKMS)([-_.:]?\d|$)", re.IGNORECASE)
PRESENTATION = "org.streamkit.DisplayLayout1"
PRESENTATION_PATH = "/org/streamkit/DisplayLayout1"
PREFERRED_SIZE = (1920, 1080)


def mode_size(mode):
    return mode[1:3]


def best_mode(modes):
    return max(modes, key=lambda mode: (mode[6].get("is-current", False),
                                        mode[6].get("is-preferred", False), mode[3]))


def current_layout(monitors, logical):
    mode_ids = {spec[0]: mode[0] for spec, modes, _ in monitors for mode in modes
                if mode[6].get("is-current")}
    return [(x, y, scale, transform, primary, [(spec[0], mode_ids[spec[0]], {}) for spec in specs])
            for x, y, scale, transform, primary, specs, _ in logical]


def mirror_layout(monitors, current):
    if not monitors:
        return None
    physical = [spec[0] for spec, _, _ in monitors if not MAINTENANCE_OUTPUT.match(spec[0])]
    if not physical:
        if current:
            return None
        spec, modes, _ = monitors[0]
        if not modes:
            return None
        mode = best_mode([mode for mode in modes if mode_size(mode) == PREFERRED_SIZE] or modes)
        return [(0, 0, mode[4], 0, True, [(spec[0], mode[0], {})])]

    primary_outputs = [item[0] for group in current if group[4] for item in group[5]]
    preferred = next((connector for connector in primary_outputs if connector in physical), physical[0])
    return clone_outputs(monitors, preferred)


def clone_outputs(monitors, preferred):
    ordered = sorted(monitors, key=lambda monitor: monitor[0][0] != preferred)
    common = set.intersection(*({mode_size(mode) for mode in modes if 1.0 in mode[5]}
                               for _, modes, _ in ordered))
    if not common:
        return None
    size = PREFERRED_SIZE if PREFERRED_SIZE in common else max(common, key=lambda size: (size[0] * size[1], size))
    outputs = [(spec[0], best_mode([mode for mode in modes if mode_size(mode) == size and 1.0 in mode[5]])[0], {})
               for spec, modes, _ in ordered]
    return [(0, 0, 1.0, 0, True, outputs)]


def prefer_physical_primary(layout):
    """Preserve the desktop arrangement when the driver cannot mirror it."""
    physical = [(index, primary) for index, (_, _, _, _, primary, outputs) in enumerate(layout)
                if any(not MAINTENANCE_OUTPUT.match(output[0]) for output in outputs)]
    if not physical or any(primary for _, primary in physical):
        return None
    chosen, _ = physical[0]
    return [(x, y, scale, transform, index == chosen, outputs)
            for index, (x, y, scale, transform, _, outputs) in enumerate(layout)]


def same_mirror(current, desired):
    if len(current) != 1 or desired is None:
        return False
    observed, target = current[0], desired[0]
    return (observed[:5] == target[:5] and observed[5][:1] == target[5][:1]
            and sorted(observed[5][1:]) == sorted(target[5][1:]))


def managed_layout(monitors, current, active):
    maintenance = [monitor for monitor in monitors if MAINTENANCE_OUTPUT.match(monitor[0][0])]
    if not maintenance:
        raise ValueError("No maintenance output available for the exhibit desktop")
    if active and len(maintenance) != len(monitors):
        physical = [monitor for monitor in monitors if not MAINTENANCE_OUTPUT.match(monitor[0][0])]
        current_primary = [item[0] for group in current if group[4] for item in group[5]]
        primary = next((item for item in physical if item[0][0] in current_primary), physical[0])
        connector = primary[0][0]
        mirrored = clone_outputs(monitors, connector)
        if not mirrored and len(physical) > 1:
            mirrored = clone_outputs([primary, *maintenance], connector)
        if mirrored:
            return mirrored
        # The managed compositor must cover the complete root canvas. An
        # extended desktop would expose unrelated windows to the attendee.
        modes = [mode for mode in primary[1] if 1.0 in mode[5]]
        if not modes:
            raise ValueError(f"No supported presentation mode for {connector}")
        mode = best_mode([mode for mode in modes if mode[6].get("is-preferred")] or modes)
        return [(0, 0, 1.0, 0, True, [(connector, mode[0], {})])]

    connectors = [spec[0] for spec, _, _ in maintenance]
    preferred = next((name for group in current if group[4] for name, _, _ in group[5]
                      if name in connectors), connectors[0])
    desired = clone_outputs(maintenance, preferred)
    if desired:
        return desired
    # A maintenance-only desktop can use adjacent monitors when cloning is impossible.
    groups = []
    x = 0
    for spec, modes, _ in sorted(maintenance, key=lambda monitor: monitor[0][0] != preferred):
        compatible = [mode for mode in modes if 1.0 in mode[5]]
        if not compatible:
            raise ValueError(f"No supported maintenance mode for {spec[0]}")
        mode = best_mode([mode for mode in compatible if mode_size(mode) == PREFERRED_SIZE] or compatible)
        groups.append((x, 0, 1.0, 0, spec[0] == preferred, [(spec[0], mode[0], {})]))
        x += mode[1]
    return groups


class ManagedPresentation:
    """One D-Bus connection leases the physical outputs while its app is visible."""

    def __init__(self, Gio, GLib, proxy, compositor, read_state, read_outputs, apply):
        self.gio, self.glib = Gio, GLib
        self.proxy = proxy
        self.bus = proxy.get_connection()
        self.compositor = compositor
        self.read_state, self.read_outputs, self.apply = read_state, read_outputs, apply
        self.owner = None
        self.active = False
        self.invocation = None
        self.deadline = 0
        self.applied = None

    def export(self):
        xml = f"""<node><interface name="{PRESENTATION}">
          <method name="SetPresentation"><arg name="active" type="b" direction="in"/></method>
        </interface></node>"""
        info = self.gio.DBusNodeInfo.new_for_xml(xml)
        self.bus.register_object(PRESENTATION_PATH, info.interfaces[0], self.request, None, None)
        daemon = "org.freedesktop.DBus"
        self.bus.signal_subscribe(daemon, daemon, "NameOwnerChanged", "/org/freedesktop/DBus",
                                  None, self.gio.DBusSignalFlags.NONE, self.owner_changed)
        # Do not queue behind another display layout owner or modify its outputs.
        result = self.bus.call_sync(daemon, "/org/freedesktop/DBus", daemon, "RequestName",
                                    self.glib.Variant("(su)", (PRESENTATION, 4)),
                                    None, self.gio.DBusCallFlags.NONE, 2000, None)
        if result.unpack() != (1,):
            raise RuntimeError(f"Could not acquire {PRESENTATION}")

    def trusted_sender(self, sender):
        daemon = "org.freedesktop.DBus"
        reply = self.bus.call_sync(daemon, "/org/freedesktop/DBus", daemon, "GetConnectionUnixProcessID",
                                   self.glib.Variant("(s)", (sender,)), None,
                                   self.gio.DBusCallFlags.NONE, 2000, None)
        pid, = reply.unpack()
        return os.path.samefile(f"/proc/{pid}/exe", self.compositor)

    def request(self, _bus, sender, _path, _interface, _method, parameters, invocation):
        if self.owner and self.owner != sender:
            invocation.return_dbus_error(PRESENTATION + ".Busy", "A different compositor owns the presentation")
            return
        if not self.owner:
            try:
                trusted = self.trusted_sender(sender)
            except (OSError, self.glib.Error) as error:
                invocation.return_dbus_error(PRESENTATION + ".AccessDenied", str(error))
                return
            if not trusted:
                invocation.return_dbus_error(PRESENTATION + ".AccessDenied", "Unexpected compositor executable")
                return
        self.finish("Superseded by a newer presentation request")
        self.owner = sender
        self.active, = parameters.unpack()
        self.invocation = invocation
        self.deadline = self.glib.timeout_add(2500, self.expired)
        self.reconcile()

    def finish(self, error=None):
        if self.deadline:
            self.glib.source_remove(self.deadline)
            self.deadline = 0
        if self.invocation is not None:
            if error:
                self.invocation.return_dbus_error(PRESENTATION + ".LayoutFailed", error)
            else:
                self.invocation.return_value(None)
            self.invocation = None

    def expired(self):
        self.deadline = 0
        self.finish("Timed out confirming the applied monitor configuration")
        self.active = False
        self.applied = None
        self.reconcile()
        return self.glib.SOURCE_REMOVE

    def owner_changed(self, _bus, _sender, _path, _iface, _signal, parameters):
        name, _, new = parameters.unpack()
        if self.owner == name and not new:
            self.finish("The compositor disconnected")
            self.owner = None
            self.active = False
            self.reconcile()

    def ensure(self, active):
        if not self.proxy.get_name_owner():
            raise ValueError("GNOME display configuration is unavailable")
        serial, monitors, logical, properties = self.read_state()
        if properties.get("renderer") != "xrandr":
            raise ValueError("The exhibit display requires Mutter XRandR")
        resources_serial, outputs = self.read_outputs()
        if resources_serial != serial:
            return False  # Topology changed between the two reads.
        assigned = {output[4] for output in outputs if output[2] >= 0}
        primary = next((output[4] for output in outputs if output[-1].get("primary")), None)
        current = current_layout(monitors, logical)
        for group in current:
            group[5].sort(key=lambda item: item[0] != primary)
        desired = managed_layout(monitors, current, active)
        desired_outputs = {output[0] for group in desired for output in group[5]}
        desired_primary = next(group[5][0][0] for group in desired if group[4])
        # A stop may arrive while XRandR still reports the layout that preceded
        # a just-issued enable. Wait for its event before acknowledging the stop.
        if self.applied and self.applied[0] == serial and self.applied[1] != desired:
            return False
        matches = (len(current) == len(desired) and
                   all(same_mirror([observed], [target]) for observed, target in
                       zip(sorted(current), sorted(desired))))
        if matches and primary == desired_primary and assigned == desired_outputs:
            self.applied = None
            return True
        if self.applied != (serial, desired):
            self.apply(serial, desired)
            self.applied = (serial, desired)
        # XRandR reports the actual assignment in a subsequent MonitorsChanged.
        return False

    def reconcile(self):
        try:
            if self.ensure(self.active):
                if not self.active:
                    self.owner = None
                self.finish()
        except (ValueError, self.glib.Error) as error:
            print(f"Exhibit monitor configuration failed: {error}", file=sys.stderr)
            wanted_physical = self.active
            if self.invocation is not None:
                self.finish(str(error))
                self.active = False
            if not wanted_physical:
                return self.glib.SOURCE_REMOVE
            # A rejected mirror must never fall back to an extended customer desktop.
            try:
                if self.ensure(False) and not self.active:
                    self.owner = None
            except (ValueError, self.glib.Error) as idle_error:
                print(f"Cannot secure the maintenance layout: {idle_error}", file=sys.stderr)
        return self.glib.SOURCE_REMOVE


def main():
    from gi.repository import Gio, GLib

    proxy = Gio.DBusProxy.new_for_bus_sync(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                                         None, INTERFACE, OBJECT, INTERFACE, None)
    pending = 0

    def call(method, parameters=None):
        return proxy.call_sync(method, parameters, Gio.DBusCallFlags.NONE, 4000, None)

    def apply(serial, layout):
        for method in (0, 1):  # Verify first, then apply for the current graphical session.
            call("ApplyMonitorsConfig", GLib.Variant("(uua(iiduba(ssa{sv}))a{sv})", (serial, method, layout, {})))

    def read_state():
        return call("GetCurrentState").unpack()

    def read_outputs():
        serial, _, outputs, _, _, _ = call("GetResources").unpack()
        return serial, outputs

    def reconcile():
        nonlocal pending
        pending = 0
        if managed:
            return managed.reconcile()
        if not proxy.get_name_owner():
            return GLib.SOURCE_REMOVE
        try:
            serial, monitors, logical, properties = read_state()
            if properties.get("renderer") != "xrandr":
                return GLib.SOURCE_REMOVE
            current = current_layout(monitors, logical)
            desired = mirror_layout(monitors, current)
            if same_mirror(current, desired):
                return GLib.SOURCE_REMOVE
            if desired:
                try:
                    apply(serial, desired)
                    return GLib.SOURCE_REMOVE
                except GLib.Error as error:
                    print(f"Display mirroring could not be applied: {error.message}", file=sys.stderr)
            fallback = prefer_physical_primary(current)
            if fallback:
                apply(serial, fallback)
        except GLib.Error as error:
            print(f"Display layout could not be reconciled: {error.message}", file=sys.stderr)
        return GLib.SOURCE_REMOVE

    def schedule(*_args):
        nonlocal pending
        if not pending:
            pending = GLib.idle_add(reconcile) if managed else GLib.timeout_add(400, reconcile)

    def monitor_signal(_proxy, _sender, name, _parameters):
        if name == "MonitorsChanged":
            schedule()

    managed = None
    if os.environ.get("STREAM_KIT_MANAGE_PHYSICAL_OUTPUT") == "1":
        compositor = os.environ.get("STREAM_KIT_DISPLAY_COMPOSITOR",
                                    "/opt/stream-kit/sunshine/bin/stream-kit-managed-display")
        managed = ManagedPresentation(Gio, GLib, proxy, compositor, read_state, read_outputs, apply)
        managed.export()

    def mutter_owner_changed(*_args):
        if managed:
            managed.applied = None
        schedule()

    proxy.connect("g-signal", monitor_signal)
    proxy.connect("notify::g-name-owner", mutter_owner_changed)
    schedule()
    GLib.MainLoop().run()


if __name__ == "__main__":
    main()
