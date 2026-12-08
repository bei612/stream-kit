#define _GNU_SOURCE
#include "managed.h"
#include "presentation.h"
#include "input_protocol.h"
#include "seat.h"
#include "xwayland.h"
#include <wlr/types/wlr_scene.h>
#include <wlr/interfaces/wlr_keyboard.h>
#include <endian.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
#include <xcb/res.h>

/* XWayland is a single Wayland client. Use the kernel-backed X-Resource
 * client ID for the actual X window, never its client-supplied WM_PID. */
static pid_t
x_window_pid(xcb_connection_t *conn, uint32_t window)
{
	pid_t pid = -1;
	if (!xcb_connection_has_error(conn)) {
		xcb_res_client_id_spec_t spec = {window, XCB_RES_CLIENT_ID_MASK_LOCAL_CLIENT_PID};
		xcb_res_query_client_ids_reply_t *reply = xcb_res_query_client_ids_reply(
			conn, xcb_res_query_client_ids(conn, 1, &spec), NULL);
		if (reply) {
			xcb_res_client_id_value_iterator_t it = xcb_res_query_client_ids_ids_iterator(reply);
			for (; it.rem; xcb_res_client_id_value_next(&it)) {
				if (it.data->spec.mask == spec.mask && xcb_res_client_id_value_value_length(it.data) == 1)
					pid = (pid_t)*xcb_res_client_id_value_value(it.data);
			}
			free(reply);
		}
	}
	return pid;
}

static xcb_atom_t
x_atom(xcb_connection_t *c, const char *name)
{
	xcb_intern_atom_reply_t *reply = xcb_intern_atom_reply(c, xcb_intern_atom(c, false, strlen(name), name), NULL);
	xcb_atom_t atom = reply ? reply->atom : XCB_ATOM_NONE;
	free(reply);
	return atom;
}

bool
managed_outer_init(struct cg_server *s)
{
	int screen_index = 0;
	struct managed_display *d = &s->managed;
	d->outer = xcb_connect(NULL, &screen_index);
	if (xcb_connection_has_error(d->outer)) return false;
	xcb_screen_iterator_t screens = xcb_setup_roots_iterator(xcb_get_setup(d->outer));
	while (screens.rem && screen_index-- > 0) xcb_screen_next(&screens);
	if (!screens.rem) return false;
	d->screen = screens.data;
	return true;
}

/* wlroots 0.17 exposes neither a nested X11 output XID nor a fullscreen setter.
 * Identify the compositor's own outer window via X-Resource. Never use the
 * window title, foreground focus, or an application-supplied PID. */
static void
outer_fullscreen(struct managed_display *d)
{
	if (!d->outer || d->window) return;
	xcb_connection_t *c = d->outer;
	xcb_window_t root = d->screen->root;
	xcb_get_property_reply_t *clients = xcb_get_property_reply(c, xcb_get_property(c, false, root,
		x_atom(c, "_NET_CLIENT_LIST"), XCB_ATOM_WINDOW, 0, 4096), NULL);
	int count = clients && clients->format == 32 ? xcb_get_property_value_length(clients) / 4 : 0;
	xcb_window_t *ids = count ? xcb_get_property_value(clients) : NULL;
	xcb_query_tree_reply_t *tree = NULL;
	bool managed = count > 0;
	if (!managed) {
		tree = xcb_query_tree_reply(c, xcb_query_tree(c, root), NULL);
		count = tree ? xcb_query_tree_children_length(tree) : 0;
		ids = tree ? xcb_query_tree_children(tree) : NULL;
	}
	for (int i = 0; i < count; i++) {
		if (x_window_pid(c, ids[i]) != getpid()) continue;
		if (managed) {
			xcb_client_message_event_t event = {.response_type = XCB_CLIENT_MESSAGE, .format = 32,
				.window = ids[i], .type = x_atom(c, "_NET_WM_STATE")};
			event.data.data32[0] = 1; /* _NET_WM_STATE_ADD */
			event.data.data32[1] = x_atom(c, "_NET_WM_STATE_FULLSCREEN");
			event.data.data32[3] = 1; /* application request */
			xcb_send_event(c, false, root, XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT | XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY,
				       (const char *)&event);
		} else {
			/* A bare X server has no window manager to honour EWMH. */
			uint32_t geometry[] = {0, 0, d->screen->width_in_pixels, d->screen->height_in_pixels};
			xcb_configure_window(c, ids[i], XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y |
					     XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, geometry);
		}
		xcb_flush(c);
		d->window = ids[i];
		uint32_t mask = XCB_EVENT_MASK_FOCUS_CHANGE | XCB_EVENT_MASK_STRUCTURE_NOTIFY;
		xcb_change_window_attributes(c, d->window, XCB_CW_EVENT_MASK, &mask);
		xcb_flush(c);
		break;
	}
	free(tree);
	free(clients);
}

static bool
is_descendant(pid_t root, pid_t pid)
{
	while (pid > 1) {
		if (pid == root)
			return true;
		char path[64], buf[4096];
		snprintf(path, sizeof(path), "/proc/%ld/stat", (long)pid);
		FILE *file = fopen(path, "re");
		if (!file) break;
		size_t n = fread(buf, 1, sizeof(buf)-1, file);
		fclose(file);
		buf[n] = '\0';
		char *end = strrchr(buf, ')');
		long parent;
		if (!end || sscanf(end + 1, " %*c %ld", &parent) != 1 || parent == pid || parent > INT_MAX)
			break;
		pid = (pid_t)parent;
	}
	return false;
}
bool
managed_client_global(const struct wl_client *client, const struct wl_global *global, void *data)
{
	struct cg_server *server = data;
	pid_t pid = -1;
	/* Wayland 1.22 takes a mutable pointer for this credentials accessor. */
	wl_client_get_credentials((struct wl_client *)client, &pid, NULL, NULL);
	/* wlroots creates XWayland's Wayland connection with a private socketpair.
	 * Its kernel peer credentials are those of this compositor. */
	return pid == getpid() || is_descendant(server->managed.child, pid);
}

bool
managed_owns(struct cg_server *server, struct cg_view *view, struct wlr_surface *surface)
{
	pid_t pid = -1;
	if (view->type == CAGE_XWAYLAND_VIEW) {
		xcb_connection_t *inner = xcb_connect(NULL, NULL);
		pid = x_window_pid(inner, xwayland_view_from_view(view)->xwayland_surface->window_id);
		xcb_disconnect(inner);
	} else
		wl_client_get_credentials(wl_resource_get_client(surface->resource), &pid, NULL, NULL);
	return is_descendant(server->managed.child, pid);
}

static uint32_t
timestamp_ms(void)
{
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	return (uint32_t)((uint64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000);
}

static void
cancel_contacts(struct cg_server *s)
{
	for (unsigned i = 0; i < SK_CONTACT_LIMIT; i++) {
		if (!s->managed.points[i].held) continue;
		int32_t slot = SK_SEAT_ID_BASE + i;
		struct wlr_touch_point *p = wlr_seat_touch_get_point(s->seat->seat, slot);
		if (p && p->surface)
			wlr_seat_touch_notify_cancel(s->seat->seat, p->surface);
		s->managed.points[i].held = false;
	}
}

static void
cancel_inputs(struct cg_server *s)
{
	s->managed.pending_press.op = 0;
	s->managed.pending_motion.op = 0;
	s->managed.pending_release.op = 0;
	s->managed.pointer_position.op = 0;
	cancel_contacts(s);
	managed_release_devices(s, timestamp_ms());
}

static bool
outer_focused(struct managed_display *d)
{
	if (!d->outer) return true;
	if (!d->window || xcb_connection_has_error(d->outer)) return false;
	xcb_get_input_focus_reply_t *r = xcb_get_input_focus_reply(d->outer, xcb_get_input_focus(d->outer), NULL);
	bool focused = r && r->focus == d->window;
	free(r);
	return focused;
}

static bool
send_state(struct cg_server *s, enum sk_display_op op, uint64_t request)
{
	struct sk_display_packet p = {
		.magic = htole32(SK_DISPLAY_INPUT_MAGIC), .version = SK_DISPLAY_INPUT_VERSION, .op = op, .generation = htole64(request)
	};
	return send(s->managed.fd, &p, sizeof(p), MSG_NOSIGNAL | MSG_DONTWAIT) == sizeof(p);
}

void
managed_report(struct cg_server *s, enum sk_display_op op, uint64_t request)
{
	if (!send_state(s, op, request)) wl_display_terminate(s->wl_display);
}

bool
managed_covers_output(struct cg_server *s, int width, int height)
{
	struct managed_display *d = &s->managed;
	if (!d->target || !d->outer) return false;
	if (!d->window) outer_fullscreen(d);
	if (!d->window || !outer_focused(d)) return false;
	xcb_get_window_attributes_cookie_t attr = xcb_get_window_attributes(d->outer, d->window);
	xcb_get_geometry_cookie_t root = xcb_get_geometry(d->outer, d->screen->root);
	xcb_get_geometry_cookie_t win = xcb_get_geometry(d->outer, d->window);
	xcb_translate_coordinates_cookie_t origin = xcb_translate_coordinates(d->outer, d->window, d->screen->root, 0, 0);
	xcb_get_window_attributes_reply_t *a = xcb_get_window_attributes_reply(d->outer, attr, NULL);
	xcb_get_geometry_reply_t *r = xcb_get_geometry_reply(d->outer, root, NULL);
	xcb_get_geometry_reply_t *w = xcb_get_geometry_reply(d->outer, win, NULL);
	xcb_translate_coordinates_reply_t *xy = xcb_translate_coordinates_reply(d->outer, origin, NULL);
	bool covers = a && r && w && xy && a->map_state == XCB_MAP_STATE_VIEWABLE &&
		xy->dst_x == 0 && xy->dst_y == 0 && w->width == r->width && w->height == r->height &&
		w->width == width && w->height == height;
	free(a); free(r); free(w); free(xy);
	return covers;
}

static void
publish_availability(struct cg_server *s)
{
	struct managed_display *d = &s->managed;
	bool ready = d->target && (!d->outer || d->window);
	d->focused = ready && outer_focused(d);
	if (s->managed.ready == ready) return;
	if (!ready) cancel_inputs(s);
	s->managed.ready = ready;
	if (!send_state(s, ready ? SK_DISPLAY_READY : SK_DISPLAY_UNAVAILABLE, 0))
		wl_display_terminate(s->wl_display);
}

void
managed_select(struct cg_server *s, struct cg_view *target)
{
	if (target == s->managed.target) return;
	cancel_inputs(s);
	s->managed.target = target;
	s->managed.target_revision++;
	if (target) outer_fullscreen(&s->managed);
	publish_availability(s);
}

static void complete_activation(struct cg_server *s);

static int
outer_event(int fd, uint32_t mask, void *data)
{
	struct cg_server *s = data;
	xcb_generic_event_t *event;
	while ((event = xcb_poll_for_event(s->managed.outer))) {
		unsigned type = event->response_type & 0x7f;
		free(event);
		if (type == XCB_FOCUS_OUT) cancel_inputs(s);
	}
	if (mask & (WL_EVENT_HANGUP | WL_EVENT_ERROR) || xcb_connection_has_error(s->managed.outer))
		wl_display_terminate(s->wl_display);
	else {
		publish_availability(s);
		complete_activation(s);
		presentation_check_window(s);
	}
	return 0;
}

struct surface_location {
	struct wlr_surface *surface;
	int x, y;
	bool found;
};

static void
locate_surface(struct wlr_scene_buffer *buffer, int x, int y, void *data)
{
	struct surface_location *loc = data;
	struct wlr_scene_surface *scene = wlr_scene_surface_try_from_buffer(buffer);
	if (scene && scene->surface == loc->surface) {
		loc->x = x;
		loc->y = y;
		loc->found = true;
	}
}

static void
deliver_input(struct cg_server *s, const struct sk_display_packet *p)
{
	struct managed_display *d = &s->managed;
	struct wlr_seat *seat = s->seat->seat;
	if (p->op == SK_DISPLAY_FRAME) {
		wlr_seat_touch_notify_frame(seat);
		return;
	}
	if (p->op >= SK_DISPLAY_POINTER_ABS && p->op <= SK_DISPLAY_KEY) {
		managed_device_event(s, p, timestamp_ms());
		return;
	}
	if (p->op < SK_DISPLAY_DOWN || p->op > SK_DISPLAY_UP) return;

	uint32_t id = le32toh(p->contact_id);
	int index = -1, available = -1;
	for (int i = 0; i < SK_CONTACT_LIMIT; i++) {
		if (d->points[i].held && d->points[i].id == id) { index = i; break; }
		if (!d->points[i].held && available < 0) available = i;
	}
	struct wlr_box box;
	wlr_output_layout_get_box(s->output_layout, NULL, &box);
	if (box.width <= 0 || box.height <= 0) return;
	double x = box.x + le16toh(p->x) * (double)(box.width - 1) / 65535.0;
	double y = box.y + le16toh(p->y) * (double)(box.height - 1) / 65535.0;
	uint32_t ms = timestamp_ms();
	if (p->op == SK_DISPLAY_DOWN) {
		struct wlr_surface *surface = NULL;
		double sx, sy;
		if (index >= 0 || available < 0 || desktop_view_at(s, x, y, &surface, &sx, &sy) != d->target) return;
		if (!wlr_seat_touch_notify_down(seat, surface, ms, SK_SEAT_ID_BASE + available, sx, sy)) return;
		d->points[available] = (struct sk_contact){true, id};
	} else if (index >= 0) {
		int32_t slot = SK_SEAT_ID_BASE + index;
		struct wlr_touch_point *point = wlr_seat_touch_get_point(seat, slot);
		if (p->op == SK_DISPLAY_UP) {
			if (point) wlr_seat_touch_notify_up(seat, ms, slot);
			d->points[index].held = false;
		} else if (point && point->surface) {
			struct surface_location loc = {.surface = point->surface};
			wlr_scene_node_for_each_buffer(&d->target->scene_tree->node, locate_surface, &loc);
			if (loc.found) wlr_seat_touch_notify_motion(seat, ms, slot, x - loc.x, y - loc.y);
			else cancel_inputs(s);
		}
	}
}

/* The window manager arbitrates activation (including grabs or a locked session).
 * All user input stays on the private Wayland seat even after GNOME grants focus. */
static void
request_activation(struct managed_display *d)
{
	xcb_client_message_event_t event = {.response_type = XCB_CLIENT_MESSAGE, .format = 32,
		.window = d->window, .type = x_atom(d->outer, "_NET_ACTIVE_WINDOW")};
	event.data.data32[0] = 2; /* a user's explicit foreground request */
	xcb_send_event(d->outer, false, d->screen->root,
		XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT | XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY, (const char *)&event);
	xcb_flush(d->outer);
}

static void
complete_activation(struct cg_server *s)
{
	struct managed_display *d = &s->managed;
	if (!d->pending_press.op) return;
	if (timestamp_ms() - d->pending_since > 750 || !d->target ||
	    le64toh(d->pending_press.generation) != d->generation) {
		d->pending_press.op = 0;
		return;
	}
	if (!d->focused || !outer_focused(d) || x_window_pid(d->outer, d->window) != getpid()) return;
	if (d->pending_press.op == SK_DISPLAY_BUTTON && d->pointer_position.op)
		deliver_input(s, &d->pointer_position);
	deliver_input(s, &d->pending_press);
	wlr_seat_touch_notify_frame(s->seat->seat);
	if (d->pending_motion.op) {
		deliver_input(s, &d->pending_motion);
		wlr_seat_touch_notify_frame(s->seat->seat);
	}
	if (d->pending_release.op) {
		deliver_input(s, &d->pending_release);
		wlr_seat_touch_notify_frame(s->seat->seat);
	}
	d->pending_press.op = 0;
}

static void
process_input(struct cg_server *s, const struct sk_display_packet *p)
{
	struct managed_display *d = &s->managed;
	uint64_t generation = le64toh(p->generation);
	if (!generation) return;
	if (p->op == SK_DISPLAY_BEGIN) {
		if (generation > d->generation) {
			cancel_inputs(s);
			d->generation = generation;
			d->generation_active = true;
		}
		return;
	}
	if (generation != d->generation || !d->generation_active) return;
	if (p->op == SK_DISPLAY_CANCEL_TOUCH) {
		if (d->pending_press.op == SK_DISPLAY_DOWN) d->pending_press.op = 0;
		cancel_contacts(s);
		return;
	}
	if (p->op == SK_DISPLAY_CANCEL_ALL) {
		d->generation_active = false;
		cancel_inputs(s);
		return;
	}
	if (!d->ready) return;
	bool press = p->op == SK_DISPLAY_DOWN || (p->op == SK_DISPLAY_BUTTON &&
		le16toh(p->x) == 1 && le32toh(p->contact_id) >= BTN_LEFT && le32toh(p->contact_id) <= BTN_TASK);
	if (d->outer && (press || p->op == SK_DISPLAY_KEY || d->pending_press.op)) {
		outer_event(0, 0, s);
	}
	if (d->focused) {
		deliver_input(s, p);
		return;
	}
	if (press && !d->pending_press.op && x_window_pid(d->outer, d->window) == getpid()) {
		d->pending_press = *p;
		d->pending_motion.op = 0;
		d->pending_release.op = 0;
		d->pending_since = timestamp_ms();
		request_activation(d);
	} else if (d->pending_press.op && d->pending_press.contact_id == p->contact_id &&
		   ((d->pending_press.op == SK_DISPLAY_DOWN && (p->op == SK_DISPLAY_MOVE || p->op == SK_DISPLAY_UP)) ||
		    (d->pending_press.op == SK_DISPLAY_BUTTON && p->op == SK_DISPLAY_BUTTON && !p->x))) {
		if (p->op == SK_DISPLAY_MOVE) d->pending_motion = *p;
		else d->pending_release = *p;
	} else if (p->op == SK_DISPLAY_POINTER_ABS && !d->pending_press.op) {
		d->pointer_position = *p;
	}
}

static int
receive_input(int fd, uint32_t mask, void *data)
{
	struct cg_server *s = data;
	/* Bound work per dispatch so a motion flood cannot starve output/vsync. */
	for (unsigned i = 0; i < 64 && !(mask & (WL_EVENT_ERROR | WL_EVENT_HANGUP)); i++) {
		struct sk_display_packet p;
		ssize_t n = recv(fd, &p, sizeof(p), MSG_DONTWAIT | MSG_TRUNC);
		if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return 0;
		if (n < 0 && errno == EINTR) continue;
		if (n != sizeof(p) || p.magic != htole32(SK_DISPLAY_INPUT_MAGIC) ||
		    p.version != SK_DISPLAY_INPUT_VERSION || p.reserved) goto stop;
		if (p.op == SK_DISPLAY_PREPARE_STOP) {
			presentation_prepare_stop(s, le64toh(p.generation));
		} else {
			process_input(s, &p);
		}
	}
	if (!(mask & (WL_EVENT_ERROR | WL_EVENT_HANGUP))) return 0;
stop:
	cancel_inputs(s);
	wl_display_terminate(s->wl_display);
	return 0;
}

bool
managed_channel_init(struct cg_server *s)
{
	if (!managed_keyboard_init(s)) return false;
	struct wl_event_loop *loop = wl_display_get_event_loop(s->wl_display);
	if (s->managed.outer) {
		s->managed.outer_events = wl_event_loop_add_fd(loop, xcb_get_file_descriptor(s->managed.outer), WL_EVENT_READABLE, outer_event, s);
		if (!s->managed.outer_events) return false;
	}
	s->managed.source = wl_event_loop_add_fd(loop, s->managed.fd, WL_EVENT_READABLE, receive_input, s);
	return s->managed.source && send_state(s, SK_DISPLAY_CREATED, 0);
}
