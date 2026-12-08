#define _POSIX_C_SOURCE 200809L
#include "presentation.h"

#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <systemd/sd-bus.h>
#include <wayland-server-core.h>

#include "managed.h"
#include "server.h"

#define LAYOUT_SERVICE "org.streamkit.DisplayLayout1"
#define LAYOUT_PATH "/org/streamkit/DisplayLayout1"

struct sk_presentation {
	struct cg_server *server;
	sd_bus *bus;
	sd_bus_slot *owner_match, *pending;
	struct wl_event_source *io, *timer;
	int desired, applied, in_flight;
	bool stop_waiting;
	uint64_t request, frame_revision;
	int frame_width, frame_height;
};

static void drive(struct sk_presentation *p);

static void
stop_reply(struct sk_presentation *p, bool off)
{
	if (!p->stop_waiting) return;
	p->stop_waiting = false;
	managed_report(p->server, off ? SK_DISPLAY_OUTPUT_OFF : SK_DISPLAY_OUTPUT_ERROR, p->request);
}

static int
method_reply(sd_bus_message *message, void *data, sd_bus_error *error)
{
	struct sk_presentation *p = data;
	p->pending = sd_bus_slot_unref(p->pending);
	if (!sd_bus_message_is_method_error(message, NULL) && sd_bus_message_has_signature(message, "")) {
		p->applied = p->in_flight;
		if (!p->applied) stop_reply(p, true);
	} else {
		const sd_bus_error *failure = sd_bus_message_get_error(message);
		fprintf(stderr, "Stream Kit: SetPresentation(%d) failed: %s\n", p->in_flight,
			failure && failure->message ? failure->message : "invalid reply");
		p->applied = -1;
		if (!p->in_flight) stop_reply(p, false);
		/* Retry an enable or wait for another stop request after a failed stop. */
		if (p->desired == p->in_flight) {
			wl_event_source_timer_update(p->timer, 1000);
			return 0;
		}
	}
	drive(p);
	return 0;
}

static int
owner_changed(sd_bus_message *message, void *data, sd_bus_error *error)
{
	struct sk_presentation *p = data;
	const char *name, *old_owner, *owner;
	if (sd_bus_message_read(message, "sss", &name, &old_owner, &owner) < 0 ||
	    strcmp(name, LAYOUT_SERVICE)) return 0;
	/* A response from the old service must never certify the new owner's state. */
	p->pending = sd_bus_slot_unref(p->pending);
	p->applied = -1;
	if (*owner) drive(p);
	else wl_event_source_timer_update(p->timer, 1000);
	return 0;
}

static void
disconnect_bus(struct sk_presentation *p)
{
	if (p->io) wl_event_source_remove(p->io);
	p->io = NULL;
	p->pending = sd_bus_slot_unref(p->pending);
	p->owner_match = sd_bus_slot_unref(p->owner_match);
	p->bus = sd_bus_close_unref(p->bus);
	p->applied = -1;
}

static int
dispatch(int fd, uint32_t mask, void *data)
{
	struct sk_presentation *p = data;
	int handled = 0;
	if (!(mask & (WL_EVENT_HANGUP | WL_EVENT_ERROR))) {
		while ((handled = sd_bus_process(p->bus, NULL)) > 0) {}
	}
	if (handled < 0 || mask & (WL_EVENT_HANGUP | WL_EVENT_ERROR)) {
		disconnect_bus(p);
		stop_reply(p, false);
		wl_event_source_timer_update(p->timer, 1000);
	} else if (p->io) {
		int events = sd_bus_get_events(p->bus);
		wl_event_source_fd_update(p->io, WL_EVENT_READABLE | ((events & POLLOUT) ? WL_EVENT_WRITABLE : 0));
	}
	return 0;
}

static bool
connect_bus(struct sk_presentation *p)
{
	if (sd_bus_open_user(&p->bus) < 0 ||
	    sd_bus_add_match(p->bus, &p->owner_match,
		"type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',"
		"member='NameOwnerChanged',arg0='" LAYOUT_SERVICE "'", owner_changed, p) < 0) goto fail;
	struct wl_event_loop *loop = wl_display_get_event_loop(p->server->wl_display);
	p->io = wl_event_loop_add_fd(loop, sd_bus_get_fd(p->bus), WL_EVENT_READABLE, dispatch, p);
	if (p->io) return true;
fail:
	disconnect_bus(p);
	return false;
}

static void
drive(struct sk_presentation *p)
{
	if (p->pending || p->desired < 0 || (!p->desired && !p->stop_waiting)) return;
	/* Every explicit stop obtains a fresh readback from the display service. */
	if (p->desired && p->applied == p->desired) return;
	if (!p->bus && !connect_bus(p)) {
		stop_reply(p, false);
		wl_event_source_timer_update(p->timer, 1000);
		return;
	}
	p->in_flight = p->desired;
	int ret = sd_bus_call_method_async(p->bus, &p->pending, LAYOUT_SERVICE, LAYOUT_PATH,
		LAYOUT_SERVICE, "SetPresentation", method_reply, p, "b", p->desired);
	if (ret < 0) {
		disconnect_bus(p);
		stop_reply(p, false);
	} else {
		int events = sd_bus_get_events(p->bus);
		wl_event_source_fd_update(p->io, WL_EVENT_READABLE | ((events & POLLOUT) ? WL_EVENT_WRITABLE : 0));
	}
	/* sd-bus may need to dispatch a timeout even when its socket stays quiet. */
	wl_event_source_timer_update(p->timer, 1000);
}

static int
retry(void *data)
{
	struct sk_presentation *p = data;
	if (p->bus) dispatch(-1, 0, p);
	drive(p);
	if (p->pending) wl_event_source_timer_update(p->timer, 1000);
	return 0;
}

bool
presentation_init(struct cg_server *server)
{
	const char *policy = getenv("STREAM_KIT_MANAGE_PHYSICAL_OUTPUT");
	if (!policy || strcmp(policy, "1")) return true;
	if (!server->managed.outer) return false;
	struct sk_presentation *p = calloc(1, sizeof(*p));
	if (!p) return false;
	p->server = server;
	p->desired = p->applied = -1;
	p->timer = wl_event_loop_add_timer(wl_display_get_event_loop(server->wl_display), retry, p);
	if (!p->timer) { free(p); return false; }
	server->managed.presentation = p;
	return true;
}

bool
presentation_waits_for_frame(const struct cg_server *server)
{
	struct sk_presentation *p = server->managed.presentation;
	return p && p->desired < 0;
}

void
presentation_frame(struct cg_server *server, int width, int height)
{
	if (!presentation_waits_for_frame(server)) return;
	struct sk_presentation *p = server->managed.presentation;
	p->frame_revision = server->managed.target_revision;
	p->frame_width = width;
	p->frame_height = height;
	presentation_check_window(server);
}

void
presentation_check_window(struct cg_server *server)
{
	if (!presentation_waits_for_frame(server)) return;
	struct sk_presentation *p = server->managed.presentation;
	if (!p->frame_width || p->frame_revision != server->managed.target_revision ||
	    !managed_covers_output(server, p->frame_width, p->frame_height)) return;
	p->desired = 1;
	drive(p);
}

void
presentation_prepare_stop(struct cg_server *server, uint64_t request)
{
	struct sk_presentation *p = server->managed.presentation;
	if (!p) { managed_report(server, SK_DISPLAY_OUTPUT_OFF, request); return; }
	p->desired = 0;
	p->stop_waiting = true;
	p->request = request;
	drive(p);
}

void
presentation_finish(struct cg_server *server)
{
	struct sk_presentation *p = server->managed.presentation;
	if (!p) return;
	wl_event_source_remove(p->timer);
	disconnect_bus(p);
	free(p);
	server->managed.presentation = NULL;
}
