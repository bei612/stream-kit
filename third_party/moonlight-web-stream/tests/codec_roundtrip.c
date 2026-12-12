// Hardware acceptance only. Compile separately, never link into the gateway.
// Generate an actual H.264 source with NVENC and decode all three outputs.
#include "../native/adaptive.c"
#include <assert.h>
#include <stdio.h>

static AVCodecContext *source_encoder(void) {
    const AVCodec *nvenc = avcodec_find_encoder_by_name("h264_nvenc");
    assert(nvenc);
    AVCodecContext *ctx = avcodec_alloc_context3(nvenc);
    assert(ctx);
    ctx->width = 1920;
    ctx->height = 1080;
    ctx->pix_fmt = AV_PIX_FMT_NV12;
    ctx->time_base = (AVRational){1, 30};
    ctx->framerate = (AVRational){30, 1};
    ctx->bit_rate = 7000000;
    ctx->max_b_frames = 0;
    assert(av_opt_set(ctx->priv_data, "delay", "0", 0) == 0);
    assert(avcodec_open2(ctx, nvenc, NULL) == 0);
    return ctx;
}

static int has_idr(const uint8_t *data, int len) {
    for (int i = 0; i + 3 < len; i++) {
        if (!data[i] && !data[i + 1] && data[i + 2] == 1 && (data[i + 3] & 31) == 5)
            return 1;
    }
    return 0;
}

int main(void) {
    AVCodecContext *src = source_encoder();
    AVFrame *frame = av_frame_alloc();
    AVPacket *input = av_packet_alloc();
    assert(frame && input);
    frame->format = src->pix_fmt;
    frame->width = src->width;
    frame->height = src->height;
    assert(av_frame_get_buffer(frame, 32) == 0);
    Codec *codec = NULL, *check[3] = {0};
    const int heights[] = {1080, 900, 720};
    const int rates[] = {5250, 3500, 2100};
    assert(sk_codec_new(&codec) == 0);
    for (int i = 0; i < 3; i++) assert(sk_codec_new(&check[i]) == 0);
    for (int n = 0; n < 90; n++) {
        assert(av_frame_make_writable(frame) == 0);
        frame->pts = n;
        for (int y = 0; y < frame->height; y++)
            memset(frame->data[0] + y * frame->linesize[0], 16 + (y + n * 8) % 220, frame->width);
        memset(frame->data[1], 128, frame->linesize[1] * frame->height / 2);
        assert(avcodec_send_frame(src, frame) == 0);
        assert(avcodec_receive_packet(src, input) == 0);
        assert(sk_codec_decode(codec, input->data, input->size) == 1);
        av_packet_unref(input);
        if (n == 44) sk_codec_release(codec, 2);
        for (int i = 0; i < 3; i++) {
            const uint8_t *output = NULL;
            int bytes = sk_codec_encode(codec, i + 1, rates[i], heights[i], i == 2 ? 24 : 30,
                                        n == 23, &output);
            if (bytes <= 0) fprintf(stderr, "tier %d encode failed: %s\n", i+1, av_err2str(bytes));
            assert(bytes > 0);
            if (n == 0 || n == 23 || (i == 1 && n == 44)) assert(has_idr(output, bytes));
            assert(sk_codec_decode(check[i], output, bytes) == 1);
            assert(check[i]->frame->height == heights[i]);
            assert(check[i]->frame->width == heights[i] * 16 / 9);
        }
    }
    const uint8_t *ignored = NULL;
    assert(sk_codec_encode(codec, 0, 1000, 1080, 30, 0, &ignored) < 0);
    assert(sk_codec_encode(codec, 4, 1000, 1080, 30, 0, &ignored) < 0);
    assert(sk_codec_decode(codec, NULL, 0) < 0);
    assert(sk_codec_encode(codec, 1, 1000, 1080, 30, 0, &ignored) < 0);
    for (int i = 0; i < 3; i++) sk_codec_free(check[i]);
    sk_codec_free(codec);
    av_frame_free(&frame);
    av_packet_free(&input);
    avcodec_free_context(&src);
    puts("90 H.264 frames × 3 NVENC tiers decoded on NVDEC");
}
