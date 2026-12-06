#define _DEFAULT_SOURCE
#include "input_protocol.h"
#include "managed.h"
#include "seat.h"
#include <endian.h>
#include <wlr/interfaces/wlr_keyboard.h>
#include <wlr/types/wlr_pointer.h>
#include <wlr/types/wlr_relative_pointer_v1.h>
#include <xkbcommon/xkbcommon.h>

bool
managed_keyboard_init(struct cg_server *s)
{
	static const struct wlr_keyboard_impl impl = {.name = "stream-kit-session"};
	struct wlr_keyboard *kb = &s->managed.keyboard;
	wlr_keyboard_init(kb, &impl, "Stream Kit");
	s->managed.keyboard_initialized = true;
	struct xkb_context *ctx = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
	if (!ctx) return false;
	struct xkb_keymap *map = xkb_keymap_new_from_names(ctx, NULL, XKB_KEYMAP_COMPILE_NO_FLAGS);
	xkb_context_unref(ctx);
	if (!map) return false;
	bool ok = wlr_keyboard_set_keymap(kb, map);
	xkb_keymap_unref(map);
	if (!ok) return false;
	wlr_keyboard_set_repeat_info(kb, 25, 600);
	wlr_seat_set_keyboard(s->seat->seat, kb);
	return true;
}

static void
send_key(struct cg_server *s, uint32_t ms, unsigned key, bool down)
{
	struct managed_display *d = &s->managed;
	if (!key || key >= KEY_CNT || d->held_keys[key] == down) return;
	d->held_keys[key] = down;
	struct wlr_keyboard_key_event ev = {.time_msec = ms, .keycode = key, .update_state = true,
		.state = down ? WL_KEYBOARD_KEY_STATE_PRESSED : WL_KEYBOARD_KEY_STATE_RELEASED};
	wlr_seat_set_keyboard(s->seat->seat, &d->keyboard);
	wlr_keyboard_notify_key(&d->keyboard, &ev);
	wlr_seat_keyboard_notify_key(s->seat->seat, ms, key, ev.state);
	wlr_seat_keyboard_notify_modifiers(s->seat->seat, &d->keyboard.modifiers);
}

static void
release_buttons(struct cg_server *s, uint32_t ms)
{
	struct managed_display *d = &s->managed;
	for (unsigned i = 0; i < sizeof(d->held_buttons) / sizeof(d->held_buttons[0]); i++) {
		if (!d->held_buttons[i]) continue;
		wlr_seat_pointer_notify_button(s->seat->seat, ms, BTN_LEFT + i, WLR_BUTTON_RELEASED);
		d->held_buttons[i] = false;
	}
	wlr_seat_pointer_notify_frame(s->seat->seat);
}
void
managed_release_devices(struct cg_server *s, uint32_t ms)
{
	for (unsigned i = 0; i < KEY_CNT; i++) {
		if (s->managed.held_keys[i]) send_key(s, ms, i, false);
	}
	release_buttons(s, ms);
}


void
managed_device_event(struct cg_server *s, const struct sk_display_packet *p, uint32_t ms)
{
	struct cg_seat *seat = s->seat;
	struct managed_display *d = &s->managed;
	uint32_t id = le32toh(p->contact_id);
	uint16_t xv = le16toh(p->x), yv = le16toh(p->y);
	if (p->op == SK_DISPLAY_KEY) {
		if (xv > 1) return;
		if (!xv || seat->seat->keyboard_state.focused_surface == d->target->wlr_surface)
			send_key(s, ms, id, xv);
		return;
	}
	double x = seat->cursor->x, y = seat->cursor->y;
	if (p->op == SK_DISPLAY_POINTER_ABS) {
		struct wlr_box box;
		wlr_output_layout_get_box(s->output_layout, NULL, &box);
		if (box.width < 1 || box.height < 1) return;
		x = box.x + (box.width - 1) * (xv / 65535.0);
		y = box.y + (box.height - 1) * (yv / 65535.0);
	} else if (p->op == SK_DISPLAY_POINTER_REL) {
		x += (int16_t)xv;
		y += (int16_t)yv;
	}
	wlr_cursor_warp_closest(seat->cursor, NULL, x, y);
	double sx, sy;
	struct wlr_surface *surface = NULL;
	struct cg_view *hit = desktop_view_at(s, seat->cursor->x, seat->cursor->y, &surface, &sx, &sy);
	if (hit != d->target) {
		/* A press may drag outside its original window. Finish held buttons on the
		 * original pointer grab, but never begin a new gesture in another window. */
		release_buttons(s, ms);
		return;
	}
	wlr_seat_pointer_notify_enter(seat->seat, surface, sx, sy);
	if (p->op == SK_DISPLAY_POINTER_ABS || p->op == SK_DISPLAY_POINTER_REL) {
		wlr_seat_pointer_notify_motion(seat->seat, ms, sx, sy);
		if (p->op == SK_DISPLAY_POINTER_REL)
			wlr_relative_pointer_manager_v1_send_relative_motion(s->relative_pointer_manager, seat->seat,
				(uint64_t)ms * 1000, (int16_t)xv, (int16_t)yv, (int16_t)xv, (int16_t)yv);
	} else if (p->op == SK_DISPLAY_BUTTON) {
		if (id < BTN_LEFT || id > BTN_TASK || xv > 1 || d->held_buttons[id - BTN_LEFT] == (bool)xv) return;
		d->held_buttons[id - BTN_LEFT] = xv;
		wlr_seat_pointer_notify_button(seat->seat, ms, id, xv ? WLR_BUTTON_PRESSED : WLR_BUTTON_RELEASED);
	} else if (p->op == SK_DISPLAY_SCROLL) {
		if (xv) wlr_seat_pointer_notify_axis(seat->seat, ms, WLR_AXIS_ORIENTATION_HORIZONTAL,
			(int16_t)xv / 8.0, (int16_t)xv, WLR_AXIS_SOURCE_WHEEL);
		if (yv) wlr_seat_pointer_notify_axis(seat->seat, ms, WLR_AXIS_ORIENTATION_VERTICAL,
			(int16_t)yv / 8.0, (int16_t)yv, WLR_AXIS_SOURCE_WHEEL);
	}
	wlr_seat_pointer_notify_frame(seat->seat);
}
