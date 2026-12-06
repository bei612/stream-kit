# Managed display

Private nested kiosk compositor for one managed application. Cage sources and the accompanying MIT license derive from commit `8a009212bcc7d7766e1f1601605a3ae923a84b1a` of cage-kiosk/cage. Upstream archive SHA-256 is `fe3241d569576d0d4e6097cb8eb760e0bdaa7c531a01a6ba5993fb966b5caa46`. This component builds against wlroots 0.17, Wayland and XCB X-Resource.

Build with `meson setup BUILD components/managed-display --buildtype=release` and `meson compile -C BUILD`. The application supervisor passes one end of a private Unix sequenced-packet socketpair using `--input-fd FD -- PROGRAM [ARG...]`. The compositor first reports that its seat exists (CREATED). It separately reports whether an owned surface can accept input (READY/UNAVAILABLE). Wayland client credentials and X-Resource client IDs establish ownership. The private seat delivers native contacts, pointer position, buttons, wheel and evdev keyboard events. A new control generation, unmap, X11 focus loss or peer shutdown releases active input. Native touch cancellation preserves held keyboard modifiers. The socket is closed on exec of the managed application.

The standalone regression in `tools/managed-display/accept.py` runs real GTK Wayland and XWayland clients on an isolated GPU-backed output, attempts a second same-UID client, and checks authority changes.
