// Owned by one gateway worker. Each compressed input is decoded once and shared
// by all active tiers. No software decoder/encoder fallback and no packet queue.
#include <errno.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavutil/opt.h>
#include <libswscale/swscale.h>

typedef struct {
    AVCodecContext *encoder;
    AVFrame *scaled;
    SwsContext *scaler;
    int input_width, input_height;
    int64_t next_pts;
} Tier;

typedef struct {
    AVCodecContext *decoder;
    AVFrame *frame, *download;
    AVPacket *packet;
    int64_t next_pts;
    int ready;
    Tier tiers[3];
} Codec;

static enum AVPixelFormat select_cuda(AVCodecContext *ctx, const enum AVPixelFormat *formats) {
    (void)ctx;
    for (; *formats != AV_PIX_FMT_NONE; ++formats)
        if (*formats == AV_PIX_FMT_CUDA) return *formats;
    return AV_PIX_FMT_NONE;
}

void sk_codec_release(Codec *codec, unsigned tier) {
    if (tier < 1 || tier > 3) return;
    Tier *t = &codec->tiers[tier - 1];
    avcodec_free_context(&t->encoder);
    sws_freeContext(t->scaler);
    av_frame_free(&t->scaled);
    *t = (Tier){0};
}

void sk_codec_free(Codec *codec) {
    if (!codec) return;
    for (unsigned tier = 1; tier <= 3; ++tier) sk_codec_release(codec, tier);
    av_packet_free(&codec->packet);
    av_frame_free(&codec->frame);
    av_frame_free(&codec->download);
    avcodec_free_context(&codec->decoder);
    free(codec);
}

int sk_codec_new(Codec **out) {
    const AVCodec *decoder = avcodec_find_decoder(AV_CODEC_ID_H264);
    if (!decoder || !avcodec_find_encoder_by_name("h264_nvenc")) return AVERROR(ENOSYS);
    Codec *codec = calloc(1, sizeof(*codec));
    if (!codec) return AVERROR(ENOMEM);
    codec->decoder = avcodec_alloc_context3(decoder);
    codec->frame = av_frame_alloc();
    codec->download = av_frame_alloc();
    codec->packet = av_packet_alloc();
    if (!codec->decoder || !codec->frame || !codec->download || !codec->packet) {
        sk_codec_free(codec);
        return AVERROR(ENOMEM);
    }
    AVCodecContext *ctx = codec->decoder;
    ctx->get_format = select_cuda;
    ctx->max_pixels = 4096 * 2304;
    ctx->thread_count = 1;
    ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
    ctx->err_recognition = AV_EF_EXPLODE;
    int rc = av_hwdevice_ctx_create(&ctx->hw_device_ctx, AV_HWDEVICE_TYPE_CUDA, NULL, NULL, 0);
    if (rc >= 0) rc = avcodec_open2(ctx, decoder, NULL);
    if (rc < 0) {
        sk_codec_free(codec);
        return rc;
    }
    *out = codec;
    return 0;
}

int sk_codec_decode(Codec *codec, const uint8_t *input, size_t bytes) {
    codec->ready = 0;
    av_frame_unref(codec->frame);
    av_frame_unref(codec->download);
    if (!bytes || bytes > 16 * 1024 * 1024) return AVERROR(EINVAL);
    AVPacket *pkt = codec->packet;
    av_packet_unref(pkt);
    int rc = av_new_packet(pkt, (int)bytes);
    if (rc < 0) return rc;
    memcpy(pkt->data, input, bytes);
    const int64_t pts = codec->next_pts++;
    pkt->pts = pkt->dts = pts;
    rc = avcodec_send_packet(codec->decoder, pkt);
    av_packet_unref(pkt);
    if (rc < 0) return rc;
    AVFrame *frame = codec->frame;
    rc = avcodec_receive_frame(codec->decoder, frame);
    if (rc == AVERROR(EAGAIN)) return 0;
    if (rc < 0) return rc;

    // A delayed or corrupted frame cannot inherit the current source RTP clock.
    if (frame->pts != pts || frame->decode_error_flags ||
        frame->flags & (AV_FRAME_FLAG_CORRUPT | AV_FRAME_FLAG_INTERLACED) ||
        frame->format != AV_PIX_FMT_CUDA || !frame->hw_frames_ctx ||
        ((AVHWFramesContext *)frame->hw_frames_ctx->data)->sw_format != AV_PIX_FMT_NV12 ||
        frame->color_trc == AVCOL_TRC_SMPTE2084 || frame->color_trc == AVCOL_TRC_ARIB_STD_B67)
        return AVERROR_INVALIDDATA;
    codec->ready = 1;
    return 1;
}

static int open_encoder(Codec *codec, Tier *tier, int width, int height, int rate, int fps) {
    AVFrame *src = codec->frame;
    const AVCodec *encoder = avcodec_find_encoder_by_name("h264_nvenc");
    AVCodecContext *ctx = tier->encoder = avcodec_alloc_context3(encoder);
    if (!ctx) return AVERROR(ENOMEM);
    tier->input_width = src->width;
    tier->input_height = src->height;
    ctx->width = width;
    ctx->height = height;
    ctx->time_base = (AVRational){1, fps};
    ctx->framerate = (AVRational){fps, 1};
    ctx->bit_rate = ctx->rc_max_rate = rate;
    ctx->rc_buffer_size = rate / fps;
    ctx->gop_size = fps * 2;
    ctx->max_b_frames = 0;
    ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
    ctx->colorspace = src->colorspace;
    ctx->color_range = src->color_range;
    ctx->color_primaries = src->color_primaries;
    ctx->color_trc = src->color_trc;
    if (width == src->width && height == src->height) {
        ctx->pix_fmt = AV_PIX_FMT_CUDA;
        ctx->hw_frames_ctx = av_buffer_ref(src->hw_frames_ctx);
        if (!ctx->hw_frames_ctx) return AVERROR(ENOMEM);
    } else {
        // Resize once per active resolution. All resized tiers share one download.
        ctx->pix_fmt = AV_PIX_FMT_NV12;
        ctx->hw_device_ctx = av_buffer_ref(codec->decoder->hw_device_ctx);
        tier->scaled = av_frame_alloc();
        tier->scaler = sws_getContext(src->width, src->height, AV_PIX_FMT_NV12,
                                      width, height, AV_PIX_FMT_NV12, SWS_BILINEAR,
                                      NULL, NULL, NULL);
        if (!tier->scaled || !tier->scaler || !ctx->hw_device_ctx) return AVERROR(ENOMEM);
        tier->scaled->format = AV_PIX_FMT_NV12;
        tier->scaled->width = width;
        tier->scaled->height = height;
        int rc = av_frame_get_buffer(tier->scaled, 32);
        if (rc < 0) return rc;
    }
    const char *options[][2] = {
        {"preset", "p2"}, {"tune", "ull"}, {"rc", "cbr"}, {"profile", "baseline"},
        {"zerolatency", "1"}, {"forced-idr", "1"}, {"delay", "0"}, {"rc-lookahead", "0"}
    };
    for (size_t i = 0; i < sizeof(options) / sizeof(options[0]); ++i) {
        int rc = av_opt_set(ctx->priv_data, options[i][0], options[i][1], 0);
        if (rc < 0) return rc;
    }
    return avcodec_open2(ctx, encoder, NULL);
}

static int encode(Codec *codec, Tier *tier, int idr, const uint8_t **data) {
    AVFrame *input = codec->frame;
    if (tier->scaler) {
        AVFrame *cpu = codec->download;
        if (!cpu->data[0]) {
            int rc = av_hwframe_transfer_data(cpu, input, 0);
            if (rc < 0) return rc;
        }
        input = tier->scaled;
        int rc = av_frame_make_writable(input);
        if (rc < 0) return rc;
        rc = sws_scale(tier->scaler, (const uint8_t *const *)cpu->data, cpu->linesize,
                       0, cpu->height, input->data, input->linesize);
        if (rc != input->height) return AVERROR_EXTERNAL;
    }
    input->pict_type = idr ? AV_PICTURE_TYPE_I : AV_PICTURE_TYPE_NONE;
    input->pts = tier->next_pts++;
    int rc = avcodec_send_frame(tier->encoder, input);
    if (rc < 0) return rc;
    AVPacket *pkt = codec->packet;
    av_packet_unref(pkt);
    rc = avcodec_receive_packet(tier->encoder, pkt);
    if (rc < 0) return rc;
    if (pkt->size <= 0 || pkt->pts != input->pts || (idr && !(pkt->flags & AV_PKT_FLAG_KEY)))
        return AVERROR_INVALIDDATA;
    *data = pkt->data;
    return pkt->size;
}

int sk_codec_encode(Codec *codec, unsigned tier, unsigned kbps, unsigned max_height,
                    unsigned fps, int idr, const uint8_t **data) {
    if (!codec->ready || tier < 1 || tier > 3 || !kbps || kbps > 500000 ||
        max_height < 16 || max_height > 4096 || !fps || fps > 240)
        return AVERROR(EINVAL);
    Tier *t = &codec->tiers[tier - 1];
    AVFrame *src = codec->frame;
    int h = FFMIN((int)max_height, src->height) & ~1;
    int w = (int)((int64_t)src->width * h / src->height) & ~1;
    if (w < 16 || h < 16) return AVERROR(EINVAL);
    int rate = kbps * 1000;
    AVCodecContext *ctx = t->encoder;
    if (ctx && (t->input_width != src->width || t->input_height != src->height ||
                ctx->width != w || ctx->height != h || ctx->bit_rate != rate ||
                ctx->framerate.num != (int)fps ||
                (ctx->hw_frames_ctx && ctx->hw_frames_ctx->data != src->hw_frames_ctx->data))) {
        sk_codec_release(codec, tier);
    }
    int rc = 0;
    if (!t->encoder) {
        rc = open_encoder(codec, t, w, h, rate, (int)fps);
        idr = 1;
    }
    if (rc >= 0) rc = encode(codec, t, idr, data);
    if (rc < 0) sk_codec_release(codec, tier);
    return rc;
}
