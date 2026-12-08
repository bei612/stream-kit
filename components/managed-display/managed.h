#ifndef SK_MANAGED_DISPLAY_H
#define SK_MANAGED_DISPLAY_H
#include <stdbool.h>
#include <stdint.h>
#include "input_protocol.h"
#include <sys/types.h>
#include <xcb/xcb.h>
#include <linux/input-event-codes.h>
#include <wlr/types/wlr_keyboard.h>
#include "input_protocol.h"
struct cg_server;
struct cg_view;
struct wlr_surface;
struct wl_event_source;
struct wl_global;
struct wl_client;
#define SK_CONTACT_LIMIT 32
#define SK_SEAT_ID_BASE 65536
struct sk_contact { bool held; uint32_t id; };
struct sk_presentation;
struct managed_display {
	struct sk_presentation *presentation;
	bool held_buttons[BTN_TASK - BTN_LEFT + 1];
	bool held_keys[KEY_CNT];
	bool keyboard_initialized;
	struct wlr_keyboard keyboard;
	struct sk_contact points[SK_CONTACT_LIMIT];
	int fd;
	const char *runtime_dir;
	xcb_connection_t *outer;
	xcb_screen_t *screen;
	xcb_window_t window;
	struct wl_event_source *outer_events;
	pid_t child;
	uint64_t generation, target_revision;
	bool ready, focused, generation_active;
	/* Only the initiating press and its matching tail survive the WM handshake. */
	struct sk_display_packet pending_press, pending_motion, pending_release, pointer_position;
	uint32_t pending_since;
	struct wl_event_source *source;
	struct cg_view *target;
};
bool managed_keyboard_init(struct cg_server *s);
void managed_device_event(struct cg_server *s, const struct sk_display_packet *p, uint32_t ms);
void managed_release_devices(struct cg_server *s, uint32_t ms);
bool managed_client_global(const struct wl_client *client, const struct wl_global *global, void *server);
bool managed_covers_output(struct cg_server *server, int width, int height);
void managed_report(struct cg_server *server, enum sk_display_op op, uint64_t request);
bool managed_outer_init(struct cg_server *server);
bool managed_channel_init(struct cg_server *server);
void managed_select(struct cg_server *server, struct cg_view *target);
bool managed_owns(struct cg_server *server, struct cg_view *view, struct wlr_surface *surface);
#endif
