#ifndef STREAM_KIT_DISPLAY_INPUT_PROTOCOL_H
#define STREAM_KIT_DISPLAY_INPUT_PROTOCOL_H
#include <stdint.h>

/* One little-endian message per datagram on an inherited AF_UNIX SOCK_SEQPACKET pair.
 * Only the supervisor sends input; a new begin retires the previous generation. */
#define SK_DISPLAY_INPUT_MAGIC UINT32_C(0x31444b53)
#define SK_DISPLAY_INPUT_VERSION 1
enum sk_display_op {
	SK_DISPLAY_READY = 1, SK_DISPLAY_BEGIN, SK_DISPLAY_DOWN, SK_DISPLAY_MOVE, SK_DISPLAY_UP,
	SK_DISPLAY_FRAME, SK_DISPLAY_CANCEL_ALL, SK_DISPLAY_UNAVAILABLE,
	SK_DISPLAY_POINTER_ABS, SK_DISPLAY_POINTER_REL, SK_DISPLAY_BUTTON, SK_DISPLAY_SCROLL, SK_DISPLAY_KEY,
	SK_DISPLAY_CANCEL_TOUCH, SK_DISPLAY_CREATED,
	SK_DISPLAY_PREPARE_STOP, SK_DISPLAY_OUTPUT_OFF, SK_DISPLAY_OUTPUT_ERROR
};
struct sk_display_packet {
	uint32_t magic;
	uint8_t version;
	uint8_t op;
	uint16_t reserved;
	uint64_t generation;
	uint32_t contact_id;
	uint16_t x;
	uint16_t y;
};
#ifdef __cplusplus
static_assert(sizeof(sk_display_packet) == 24);
#else
_Static_assert(sizeof(struct sk_display_packet) == 24, "display protocol ABI");
#endif
#endif
