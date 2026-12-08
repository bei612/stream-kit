"""Keep the GNOME exhibit desktop mirrored on its connected display outputs."""

import re
import sys


INTERFACE = "org.gnome.Mutter.DisplayConfig"
OBJECT = "/org/gnome/Mutter/DisplayConfig"
MAINTENANCE_OUTPUT = re.compile(r"^(Virtual|VKMS)([-_.:]?\d|$)", re.IGNORECASE)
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

    def reconcile():
        nonlocal pending
        pending = 0
        if not proxy.get_name_owner():
            return GLib.SOURCE_REMOVE
        try:
            serial, monitors, logical, properties = call("GetCurrentState").unpack()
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
            pending = GLib.timeout_add(400, reconcile)

    def monitor_signal(_proxy, _sender, name, _parameters):
        if name == "MonitorsChanged":
            schedule()

    proxy.connect("g-signal", monitor_signal)
    proxy.connect("notify::g-name-owner", schedule)
    schedule()
    GLib.MainLoop().run()


if __name__ == "__main__":
    main()
