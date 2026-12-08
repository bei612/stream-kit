/*
 * Cage: A Wayland kiosk.
 *
 * Copyright (C) 2018-2021 Jente Hidskes
 * Copyright (C) 2019 The Sway authors
 *
 * See the LICENSE file accompanying this file.
 */

#define _POSIX_C_SOURCE 200809L

#include "config.h"

#include <assert.h>
#include <fcntl.h>
#include <stdio.h>
#include <glob.h>
#include <string.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <unistd.h>
#include <wayland-server-core.h>
#include <wlr/backend.h>
#include <wlr/backend/wayland.h>
#include <wlr/backend/headless.h>
#include <wlr/render/allocator.h>
#include <wlr/render/gles2.h>
#include <wlr/config.h>
#if WLR_HAS_X11_BACKEND
#include <wlr/backend/x11.h>
#endif
#include <wlr/render/wlr_renderer.h>
#include <wlr/types/wlr_compositor.h>
#include <wlr/types/wlr_data_device.h>
#include <wlr/types/wlr_matrix.h>
#include <wlr/types/wlr_output.h>
#include <wlr/types/wlr_output_layout.h>
#include <wlr/types/wlr_output_management_v1.h>
#include <wlr/types/wlr_scene.h>
#include <wlr/types/wlr_xdg_shell.h>
#include <wlr/util/log.h>
#include <wlr/util/region.h>

#include "output.h"
#include "presentation.h"
#include "seat.h"
#include "server.h"
#include "view.h"
#if CAGE_HAS_XWAYLAND
#include "xwayland.h"
#endif

#define OUTPUT_CONFIG_UPDATED                                                                                          \
	(WLR_OUTPUT_STATE_ENABLED | WLR_OUTPUT_STATE_MODE | WLR_OUTPUT_STATE_SCALE | WLR_OUTPUT_STATE_TRANSFORM |      \
	 WLR_OUTPUT_STATE_ADAPTIVE_SYNC_ENABLED)

static void
update_output_manager_config(struct cg_server *server)
{
	if (!server->output_manager_v1) return;
	struct wlr_output_configuration_v1 *config = wlr_output_configuration_v1_create();

	struct cg_output *output;
	wl_list_for_each (output, &server->outputs, link) {
		struct wlr_output *wlr_output = output->wlr_output;
		struct wlr_output_configuration_head_v1 *config_head =
			wlr_output_configuration_head_v1_create(config, wlr_output);
		struct wlr_box output_box;

		wlr_output_layout_get_box(server->output_layout, wlr_output, &output_box);
		if (!wlr_box_empty(&output_box)) {
			config_head->state.x = output_box.x;
			config_head->state.y = output_box.y;
		}
	}

	wlr_output_manager_v1_set_configuration(server->output_manager_v1, config);
}

static inline void
output_layout_add_auto(struct cg_output *output)
{
	assert(output->scene_output != NULL);
	struct wlr_output_layout_output *layout_output =
		wlr_output_layout_add_auto(output->server->output_layout, output->wlr_output);
	wlr_scene_output_layout_add_output(output->server->scene_output_layout, layout_output, output->scene_output);
}

static inline void
output_layout_add(struct cg_output *output, int32_t x, int32_t y)
{
	assert(output->scene_output != NULL);
	struct wlr_output_layout_output *layout_output =
		wlr_output_layout_add(output->server->output_layout, output->wlr_output, x, y);
	wlr_scene_output_layout_add_output(output->server->scene_output_layout, layout_output, output->scene_output);
}

static inline void
output_layout_remove(struct cg_output *output)
{
	wlr_output_layout_remove(output->server->output_layout, output->wlr_output);
}

static void
output_enable(struct cg_output *output)
{
	struct wlr_output *wlr_output = output->wlr_output;

	/* Outputs get enabled by the backend before firing the new_output event,
	 * so we can't do a check for already enabled outputs here unless we
	 * duplicate the enabled property in cg_output. */
	wlr_log(WLR_DEBUG, "Enabling output %s", wlr_output->name);

	struct wlr_output_state state = {0};
	wlr_output_state_set_enabled(&state, true);

	if (wlr_output_commit_state(wlr_output, &state)) {
		output_layout_add_auto(output);
	}

	update_output_manager_config(output->server);
}

static void
output_disable(struct cg_output *output)
{
	struct wlr_output *wlr_output = output->wlr_output;
	if (!wlr_output->enabled) {
		wlr_log(WLR_DEBUG, "Not disabling already disabled output %s", wlr_output->name);
		return;
	}

	wlr_log(WLR_DEBUG, "Disabling output %s", wlr_output->name);
	struct wlr_output_state state = {0};
	wlr_output_state_set_enabled(&state, false);
	wlr_output_commit_state(wlr_output, &state);
	output_layout_remove(output);
}

static bool
output_apply_config(struct cg_output *output, struct wlr_output_configuration_head_v1 *head, bool test_only)
{
	struct wlr_output_state state = {0};
	wlr_output_state_set_enabled(&state, head->state.enabled);

	if (head->state.enabled) {
		/* Do not mess with these parameters for output to be disabled */
		wlr_output_state_set_scale(&state, head->state.scale);
		wlr_output_state_set_transform(&state, head->state.transform);

		if (head->state.mode) {
			wlr_output_state_set_mode(&state, head->state.mode);
		} else {
			wlr_output_state_set_custom_mode(&state, head->state.custom_mode.width,
							 head->state.custom_mode.height,
							 head->state.custom_mode.refresh);
		}
	}

	if (test_only) {
		bool ret = wlr_output_test_state(output->wlr_output, &state);
		return ret;
	}

	/* Apply output configuration */
	if (!wlr_output_commit_state(output->wlr_output, &state)) {
		return false;
	}

	if (head->state.enabled) {
		output_layout_add(output, head->state.x, head->state.y);
	} else {
		output_layout_remove(output);
	}

	return true;
}

struct frame_sample {
	struct wl_list watchers;
	bool sampled;
};
struct sample_watch {
	struct wl_list link;
	struct wl_listener sample;
	struct frame_sample *frame;
};

static void
sampled(struct wl_listener *listener, void *data)
{
	struct sample_watch *watch = wl_container_of(listener, watch, sample);
	watch->frame->sampled = true;
}

static void
watch_content(struct wlr_scene_buffer *buffer, int x, int y, void *data)
{
	struct wlr_scene_surface *surface = wlr_scene_surface_try_from_buffer(buffer);
	if (!surface) return;
	struct wlr_surface *root = wlr_surface_get_root_surface(surface->surface);
	struct cg_view *view = root ? view_from_wlr_surface(root) : NULL;
	/* view_map attaches this object only after checking the client process tree. */
	if (!view || !view->wlr_surface || !view_is_primary(view)) return;
	struct frame_sample *frame = data;
	struct sample_watch *watch = calloc(1, sizeof(*watch));
	if (!watch) return;
	watch->frame = frame;
	watch->sample.notify = sampled;
	wl_signal_add(&buffer->events.output_sample, &watch->sample);
	wl_list_insert(&frame->watchers, &watch->link);
}

static void
handle_output_present(struct wl_listener *listener, void *data)
{
	struct cg_output *output = wl_container_of(listener, output, present);
	struct wlr_output_event_present *event = data;
	if (!output->awaiting_present || output->content_commit != event->commit_seq) return;
	output->awaiting_present = false;
	if (event->presented && output->target_revision == output->server->managed.target_revision) {
		presentation_frame(output->server, output->content_width, output->content_height);
	}
}

static void
handle_output_frame(struct wl_listener *listener, void *data)
{
	struct cg_output *output = wl_container_of(listener, output, frame);

	if (!output->wlr_output->enabled || !output->scene_output) {
		return;
	}

	struct frame_sample frame = {0};
	wl_list_init(&frame.watchers);
	if (presentation_waits_for_frame(output->server) && !output->awaiting_present) {
		wlr_scene_output_for_each_buffer(output->scene_output, watch_content, &frame);
	}
	/* wlroots 0.17 X11 sends the current sequence to PresentPixmap before
	 * the common output commit increments it. Static clients may submit only once. */
	uint32_t x11_serial = output->wlr_output->commit_seq;
	bool committed = wlr_scene_output_commit(output->scene_output, NULL);
	struct sample_watch *watch, *tmp;
	wl_list_for_each_safe(watch, tmp, &frame.watchers, link) {
		wl_list_remove(&watch->sample.link);
		wl_list_remove(&watch->link);
		free(watch);
	}
	if (committed && frame.sampled) {
		output->content_commit = x11_serial;
		output->target_revision = output->server->managed.target_revision;
		output->content_width = output->wlr_output->width;
		output->content_height = output->wlr_output->height;
		output->awaiting_present = true;
	}

	struct timespec now = {0};
	clock_gettime(CLOCK_MONOTONIC, &now);
	wlr_scene_output_send_frame_done(output->scene_output, &now);
}

static void
handle_output_commit(struct wl_listener *listener, void *data)
{
	struct cg_output *output = wl_container_of(listener, output, commit);
	struct wlr_output_event_commit *event = data;

	/* Notes:
	 * - output layout change will also be called if needed to position the views
	 * - always update output manager configuration even if the output is now disabled */

	if (event->state->committed & OUTPUT_CONFIG_UPDATED) {
		update_output_manager_config(output->server);
	}
}

static void
handle_output_request_state(struct wl_listener *listener, void *data)
{
	struct cg_output *output = wl_container_of(listener, output, request_state);
	struct wlr_output_event_request_state *event = data;

	if (wlr_output_commit_state(output->wlr_output, event->state)) {
		update_output_manager_config(output->server);
	}
}

void
handle_output_layout_change(struct wl_listener *listener, void *data)
{
	struct cg_server *server = wl_container_of(listener, server, output_layout_change);

	view_position_all(server);
	update_output_manager_config(server);
}

static bool
is_nested_output(struct cg_output *output)
{
	if (wlr_output_is_wl(output->wlr_output)) {
		return true;
	}
#if WLR_HAS_X11_BACKEND
	if (wlr_output_is_x11(output->wlr_output)) {
		return true;
	}
#endif
	return false;
}

static void
output_destroy(struct cg_output *output)
{
	struct cg_server *server = output->server;
	bool was_nested_output = is_nested_output(output);

	output->wlr_output->data = NULL;

	wl_list_remove(&output->destroy.link);
	wl_list_remove(&output->commit.link);
	wl_list_remove(&output->request_state.link);
	wl_list_remove(&output->frame.link);
	wl_list_remove(&output->present.link);
	wl_list_remove(&output->link);

	output_layout_remove(output);

	free(output);

	if (wl_list_empty(&server->outputs) && was_nested_output) {
		wl_display_terminate(server->wl_display);
	} else if (server->output_mode == CAGE_MULTI_OUTPUT_MODE_LAST && !wl_list_empty(&server->outputs)) {
		struct cg_output *prev = wl_container_of(server->outputs.next, prev, link);
		output_enable(prev);
		view_position_all(server);
	}
}

static void
handle_output_destroy(struct wl_listener *listener, void *data)
{
	struct cg_output *output = wl_container_of(listener, output, destroy);
	output_destroy(output);
}

#if WLR_HAS_X11_BACKEND
/* X11's DRI3 device owns presentation. Some drivers can import a buffer from
 * another GPU but cannot render into their own exported buffers. Keep the
 * renderer and allocator on the same render node and test the actual output.
 * This negotiation happens before clients receive any renderer-owned globals. */
static bool
try_x11_render_node(struct cg_server *server, struct wlr_output *output,
		    const struct wlr_output_state *state, const char *node)
{
	int fd = open(node, O_RDWR | O_CLOEXEC);
	if (fd < 0) return false;
	struct wlr_renderer *renderer = wlr_gles2_renderer_create_with_drm_fd(fd);
	close(fd);
	if (!renderer) return false;

	/* A backend without a display DRM fd lets wlroots allocate on the
	 * renderer's node. It is never started and has no inputs or outputs. */
	struct wlr_backend *allocation = wlr_headless_backend_create(server->wl_display);
	struct wlr_allocator *allocator = allocation ? wlr_allocator_autocreate(allocation, renderer) : NULL;
	if (allocation) wlr_backend_destroy(allocation);
	if (allocator && wlr_output_init_render(output, allocator, renderer)) {
		if (wlr_output_commit_state(output, state)) {
			wlr_allocator_destroy(server->allocator);
			wlr_renderer_destroy(server->renderer);
			server->allocator = allocator;
			server->renderer = renderer;
			fprintf(stderr, "Stream Kit: X11 display committed using alternate render node %s\n", node);
			return true;
		}
		/* Drop this node's swapchain before destroying its allocator. */
		wlr_output_init_render(output, server->allocator, server->renderer);
	}
	wlr_allocator_destroy(allocator);
	wlr_renderer_destroy(renderer);
	return false;
}

#endif

static bool
commit_initial_output(struct cg_server *server, struct wlr_output *output,
		      const struct wlr_output_state *state)
{
	if (wlr_output_commit_state(output, state)) return true;
#if WLR_HAS_X11_BACKEND
	/* Never change renderer after a client or another output can reference it. */
	if (!wlr_output_is_x11(output) || server->renderer_published ||
	    !wl_list_empty(&server->output_layout->outputs) ||
	    (getenv("WLR_RENDERER") && strcmp(getenv("WLR_RENDERER"), "gles2") &&
	     strcmp(getenv("WLR_RENDERER"), "auto"))) return false;
	const char *requested = getenv("WLR_RENDER_DRM_DEVICE");
	if (requested) return try_x11_render_node(server, output, state, requested);
	glob_t nodes = {0};
	bool enabled = false;
	struct stat current;
	bool have_current = fstat(wlr_renderer_get_drm_fd(server->renderer), &current) == 0;
	if (glob("/dev/dri/renderD*", 0, NULL, &nodes) == 0) {
		for (size_t i = 0; i < nodes.gl_pathc && !enabled; i++) {
			struct stat candidate;
			if (stat(nodes.gl_pathv[i], &candidate) < 0 ||
			    (have_current && candidate.st_rdev == current.st_rdev)) continue;
			enabled = try_x11_render_node(server, output, state, nodes.gl_pathv[i]);
		}
	}
	globfree(&nodes);
	return enabled;
#else
	return false;
#endif
}

void
handle_new_output(struct wl_listener *listener, void *data)
{
	struct cg_server *server = wl_container_of(listener, server, new_output);
	struct wlr_output *wlr_output = data;

	if (!wlr_output_init_render(wlr_output, server->allocator, server->renderer)) {
		wlr_log(WLR_ERROR, "Failed to initialize output rendering");
		return;
	}

	struct cg_output *output = calloc(1, sizeof(struct cg_output));
	if (!output) {
		wlr_log(WLR_ERROR, "Failed to allocate output");
		return;
	}

	output->wlr_output = wlr_output;
	wlr_output->data = output;
	output->server = server;

	wl_list_insert(&server->outputs, &output->link);

	output->commit.notify = handle_output_commit;
	wl_signal_add(&wlr_output->events.commit, &output->commit);
	output->request_state.notify = handle_output_request_state;
	wl_signal_add(&wlr_output->events.request_state, &output->request_state);
	output->destroy.notify = handle_output_destroy;
	wl_signal_add(&wlr_output->events.destroy, &output->destroy);
	output->present.notify = handle_output_present;
	wl_signal_add(&wlr_output->events.present, &output->present);
	output->frame.notify = handle_output_frame;
	wl_signal_add(&wlr_output->events.frame, &output->frame);

	output->scene_output = wlr_scene_output_create(server->scene, wlr_output);
	if (!output->scene_output) {
		wlr_log(WLR_ERROR, "Failed to allocate scene output");
		return;
	}

	struct wlr_output_state state = {0};
	wlr_output_state_set_enabled(&state, true);
	if (!wl_list_empty(&wlr_output->modes)) {
		struct wlr_output_mode *preferred_mode = wlr_output_preferred_mode(wlr_output);
		if (preferred_mode) {
			wlr_output_state_set_mode(&state, preferred_mode);
		}
		if (!wlr_output_test_state(wlr_output, &state)) {
			struct wlr_output_mode *mode;
			wl_list_for_each (mode, &wlr_output->modes, link) {
				if (mode == preferred_mode) {
					continue;
				}

				wlr_output_state_set_mode(&state, mode);
				if (wlr_output_test_state(wlr_output, &state)) {
					break;
				}
			}
		}
	}

	if (server->output_mode == CAGE_MULTI_OUTPUT_MODE_LAST && wl_list_length(&server->outputs) > 1) {
		struct cg_output *next = wl_container_of(output->link.next, next, link);
		output_disable(next);
	}

	if (!wlr_xcursor_manager_load(server->seat->xcursor_manager, wlr_output->scale)) {
		wlr_log(WLR_ERROR, "Cannot load XCursor theme for output '%s' with scale %f", wlr_output->name,
			wlr_output->scale);
	}

	wlr_log(WLR_DEBUG, "Enabling new output %s", wlr_output->name);
	if (commit_initial_output(server, wlr_output, &state)) {
		output_layout_add_auto(output);
	}

	view_position_all(output->server);
	update_output_manager_config(output->server);
}

void
output_set_window_title(struct cg_output *output, const char *title)
{
	struct wlr_output *wlr_output = output->wlr_output;

	if (!wlr_output->enabled) {
		wlr_log(WLR_DEBUG, "Not setting window title for disabled output %s", wlr_output->name);
		return;
	}

	if (wlr_output_is_wl(wlr_output)) {
		wlr_wl_output_set_title(wlr_output, title);
#if WLR_HAS_X11_BACKEND
	} else if (wlr_output_is_x11(wlr_output)) {
		wlr_x11_output_set_title(wlr_output, title);
#endif
	}
}

static bool
output_config_apply(struct cg_server *server, struct wlr_output_configuration_v1 *config, bool test_only)
{
	struct wlr_output_configuration_head_v1 *head;

	wl_list_for_each (head, &config->heads, link) {
		struct cg_output *output = head->state.output->data;

		if (!output_apply_config(output, head, test_only)) {
			return false;
		}
	}

	return true;
}

void
handle_output_manager_apply(struct wl_listener *listener, void *data)
{
	struct cg_server *server = wl_container_of(listener, server, output_manager_apply);
	struct wlr_output_configuration_v1 *config = data;

	if (output_config_apply(server, config, false)) {
		wlr_output_configuration_v1_send_succeeded(config);
	} else {
		wlr_output_configuration_v1_send_failed(config);
	}

	wlr_output_configuration_v1_destroy(config);
}

void
handle_output_manager_test(struct wl_listener *listener, void *data)
{
	struct cg_server *server = wl_container_of(listener, server, output_manager_test);
	struct wlr_output_configuration_v1 *config = data;

	if (output_config_apply(server, config, true)) {
		wlr_output_configuration_v1_send_succeeded(config);
	} else {
		wlr_output_configuration_v1_send_failed(config);
	}

	wlr_output_configuration_v1_destroy(config);
}
