#ifndef SK_PRESENTATION_H
#define SK_PRESENTATION_H
#include <stdbool.h>
#include <stdint.h>

struct cg_server;
struct sk_presentation;

bool presentation_init(struct cg_server *server);
void presentation_finish(struct cg_server *server);
bool presentation_waits_for_frame(const struct cg_server *server);
void presentation_frame(struct cg_server *server, int width, int height);
void presentation_check_window(struct cg_server *server);
void presentation_prepare_stop(struct cg_server *server, uint64_t request);
#endif
