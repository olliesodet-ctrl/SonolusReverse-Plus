import { Logger } from "../../utils/Logger";
import { Platform } from "../../utils/Platform";
import type { IVideoDecoder, VideoFrameHandle, VideoOpenOptions } from "./IVideoDecoder";

/**
 * Native Android FFmpeg video decoder powered by Frida CModule + pthread.
 *
 * Uses the FFmpeg 5.0 shared libraries bundled inside Sonolus 1.1.5
 * (libavutil 57.x, libswscale 6.x, libavcodec 59.x, libavformat 59.x).
 *
 * Decoding and YUV -> RGBA + downscale + vertical flip (for Unity Texture2D)
 * all run on a dedicated background pthread with triple-buffered RGBA frames
 * so the Unity render/gameplay thread never blocks.
 */

const DECODER_C_SOURCE = `
#include <stdint.h>
#include <stddef.h>

typedef struct {
    int64_t tv_sec;
    int64_t tv_nsec;
} MonoTimespec;

/* ---- External libc functions ---- */
extern void *calloc(size_t nmemb, size_t size);
extern void *malloc(size_t size);
extern void free(void *ptr);
extern int pthread_create(void **thread, const void *attr, void *(*start_routine)(void *), void *arg);
extern int pthread_join(void *thread, void **retval);
extern int pthread_mutex_init(void *mutex, const void *attr);
extern int pthread_mutex_destroy(void *mutex);
extern int pthread_mutex_lock(void *mutex);
extern int pthread_mutex_unlock(void *mutex);
extern int pthread_condattr_init(void *attr);
extern int pthread_condattr_setclock(void *attr, int clock_id);
extern int pthread_condattr_destroy(void *attr);
extern int pthread_cond_init(void *cond, const void *attr);
extern int pthread_cond_destroy(void *cond);
extern int pthread_cond_wait(void *cond, void *mutex);
extern int pthread_cond_timedwait(void *cond, void *mutex, const MonoTimespec *abstime);
extern int pthread_cond_signal(void *cond);
extern int clock_gettime(int clk_id, MonoTimespec *tp);

/* ---- External FFmpeg functions ---- */
extern int avformat_open_input(void **ps, const char *url, void *fmt, void **options);
extern int avformat_find_stream_info(void *ic, void **options);
extern void avformat_close_input(void **s);
extern int av_find_best_stream(void *ic, int type, int wanted_stream_nb, int related_stream, void **decoder_ret, int flags);
extern int av_read_frame(void *s, void *pkt);
extern int av_seek_frame(void *s, int stream_index, int64_t timestamp, int flags);

extern void *avcodec_find_decoder(int id);
extern void *avcodec_alloc_context3(const void *codec);
extern int avcodec_parameters_to_context(void *codec, const void *par);
extern int avcodec_open2(void *avctx, const void *codec, void **options);
extern void avcodec_free_context(void **avctx);
extern void avcodec_flush_buffers(void *avctx);
extern int avcodec_send_packet(void *avctx, const void *avpkt);
extern int avcodec_receive_frame(void *avctx, void *frame);
extern void *av_packet_alloc(void);
extern void av_packet_free(void **pkt);
extern void av_packet_unref(void *pkt);

extern void *av_frame_alloc(void);
extern void av_frame_free(void **frame);
extern void av_frame_unref(void *frame);
extern int av_opt_set_int(void *obj, const char *name, int64_t val, int search_flags);
extern void av_log_set_level(int level);

extern void *sws_getContext(int srcW, int srcH, int srcFormat,
                            int dstW, int dstH, int dstFormat,
                            int flags, void *srcFilter, void *dstFilter, const double *param);
extern int sws_scale(void *c, const uint8_t *const srcSlice[], const int srcStride[],
                     int srcSliceY, int srcSliceH, uint8_t *const dst[], const int dstStride[]);
extern void sws_freeContext(void *swsContext);

/* ---- Verified FFmpeg 5.0 (Lavf59 / Lavc59 / Lavu57) ARM64 struct offsets ---- */
#define AVFORMAT_STREAMS_OFF        0x30
#define AVSTREAM_TIMEBASE_NUM_OFF   0x10
#define AVSTREAM_TIMEBASE_DEN_OFF   0x14
#define AVSTREAM_CODECPAR_OFF       0xd0

#define AVCODECPAR_CODEC_ID_OFF     0x04
#define AVCODECPAR_WIDTH_OFF        0x38
#define AVCODECPAR_HEIGHT_OFF       0x3c

#define AVFRAME_DATA_OFF            0x00
#define AVFRAME_LINESIZE_OFF        0x40
#define AVFRAME_WIDTH_OFF           0x68
#define AVFRAME_HEIGHT_OFF          0x6c
#define AVFRAME_FORMAT_OFF          0x74
#define AVFRAME_PTS_OFF             0x88
#define AVFRAME_PKT_DTS_OFF         0x90

#define AVPACKET_STREAM_IDX_OFF     0x24

#define AVMEDIA_TYPE_VIDEO          0
#define AV_PIX_FMT_YUV420P          0
#define AV_PIX_FMT_YUVJ420P         12
#define AV_PIX_FMT_NV12             23
#define AV_PIX_FMT_RGBA             26
#define SWS_BILINEAR                2
#define AVSEEK_FLAG_BACKWARD        1
#define AV_NOPTS_VALUE              ((int64_t)0x8000000000000000ULL)
#define AVERROR_EAGAIN              (-11)
#define AVERROR_EOF                 (-541478725)

#define CLOCK_REALTIME              0
#define CLOCK_MONOTONIC             1
#define MAX_OUT_WIDTH               1920
#define NUM_SLOTS                   3

#define WAIT_NONE                   0
#define WAIT_PAUSED                 1
#define WAIT_EOF                    2
#define WAIT_PRESTART               3
#define WAIT_PACING                 4

typedef struct {
    void *fmt_ctx;
    void *codec_ctx;
    void *sws_ctx;
    void *pkt;
    void *frame;

    int stream_idx;
    int tb_num;
    int tb_den;

    int src_w;
    int src_h;
    int crop_h;
    int candidate_crop_h;
    int crop_verified;
    int out_w;
    int out_h;
    int sws_in_w;
    int sws_in_h;
    int sws_in_fmt;
    int buf_size;

    uint8_t *slots[NUM_SLOTS];
    int ready_slot;
    int in_use_slot;
    uint32_t ready_seq;
    uint32_t consumed_seq;

    /* 64-byte aligned opaque buffers for Bionic pthread_mutex_t & pthread_cond_t */
    uint64_t mutex[8];
    uint64_t cond[8];
    int cond_clock_id;
    int wait_reason;
    double wait_pts;
    void *thread;
    int thread_running;

    volatile int stop_flag;
    int paused;
    int eof_reached;
    volatile int seek_requested;
    double seek_target_sec;
    double target_time_sec;
    double last_pts_sec;
    double playback_speed;
    int have_frame;
} DecoderState;

static inline double normalize_speed(double speed) {
    if (!(speed > 0.0)) return 1.0;
    if (speed < 0.1) return 0.1;
    if (speed > 10.0) return 10.0;
    return speed;
}

static inline int32_t read_s32(const void *base, size_t off) {
    return *(const int32_t *)((const uint8_t *)base + off);
}

static inline int64_t read_s64(const void *base, size_t off) {
    return *(const int64_t *)((const uint8_t *)base + off);
}

static inline void *read_ptr(const void *base, size_t off) {
    return *(void *const *)((const uint8_t *)base + off);
}

static double pts_to_sec(const DecoderState *s, int64_t pts) {
    if (pts == AV_NOPTS_VALUE || s->tb_den <= 0) return -1.0;
    return (double)pts * (double)s->tb_num / (double)s->tb_den;
}

static void wait_cond_ms_locked(DecoderState *s, int wait_ms) {
    if (wait_ms <= 0) {
        pthread_cond_wait(s->cond, s->mutex);
        return;
    }
    MonoTimespec ts;
    if (clock_gettime(s->cond_clock_id, &ts) != 0) {
        return;
    }
    int64_t add_ns = (int64_t)wait_ms * 1000000LL;
    ts.tv_sec += add_ns / 1000000000LL;
    ts.tv_nsec += add_ns % 1000000000LL;
    if (ts.tv_nsec >= 1000000000LL) {
        ts.tv_sec += 1;
        ts.tv_nsec -= 1000000000LL;
    }
    pthread_cond_timedwait(s->cond, s->mutex, &ts);
}

static int ensure_sws(DecoderState *s, int fw, int fh, int ffmt) {
    if (s->sws_ctx && s->sws_in_w == fw && s->sws_in_h == fh && s->sws_in_fmt == ffmt) {
        return 0;
    }
    if (s->sws_ctx) {
        sws_freeContext(s->sws_ctx);
        s->sws_ctx = NULL;
    }
    if (fw <= 0 || fh <= 0 || ffmt < 0) return -1;

    s->sws_ctx = sws_getContext(fw, fh, ffmt, s->out_w, s->out_h, AV_PIX_FMT_RGBA, SWS_BILINEAR, NULL, NULL, NULL);
    if (!s->sws_ctx) return -1;

    s->sws_in_w = fw;
    s->sws_in_h = fh;
    s->sws_in_fmt = ffmt;
    return 0;
}

static int pick_write_slot(const DecoderState *s) {
    for (int i = 0; i < NUM_SLOTS; i++) {
        if (i != s->in_use_slot && i != s->ready_slot) {
            return i;
        }
    }
    return (s->in_use_slot == 0) ? 1 : 0;
}

static void verify_bottom_padding(DecoderState *s, const uint8_t *y_plane, int y_stride, int fw, int fh, int ffmt) {
    if (s->crop_verified || s->candidate_crop_h <= 0 || fh <= s->candidate_crop_h) return;
    if (!y_plane || y_stride < fw || fw < 32) return;
    if (ffmt != AV_PIX_FMT_YUV420P && ffmt != AV_PIX_FMT_YUVJ420P && ffmt != AV_PIX_FMT_NV12) {
        s->crop_verified = 1;
        return;
    }

    int step = fw / 32;
    if (step < 1) step = 1;

    int active_row = s->candidate_crop_h - 2;
    int active_sum = 0;
    int active_cnt = 0;
    const uint8_t *arow = y_plane + (size_t)active_row * (size_t)y_stride;
    for (int x = 0; x < fw; x += step) {
        active_sum += arow[x];
        active_cnt++;
    }

    int pad_sum = 0;
    int pad_cnt = 0;
    for (int y = s->candidate_crop_h; y < fh; y++) {
        const uint8_t *prow = y_plane + (size_t)y * (size_t)y_stride;
        for (int x = 0; x < fw; x += step) {
            pad_sum += prow[x];
            pad_cnt++;
        }
    }

    if (active_cnt <= 0 || pad_cnt <= 0) return;
    int avg_active = active_sum / active_cnt;
    int avg_pad = pad_sum / pad_cnt;

    /* If the bottom rows actually contain bright image content, cancel auto-crop to avoid cutting real video */
    if (avg_pad > 52) {
        s->crop_h = fh;
        s->crop_verified = 1;
    } else if (avg_active > 52 && avg_pad < 34) {
        /* Confirmed dead dark H.264/USM padding at the bottom; lock crop permanently */
        s->crop_verified = 1;
    }
}

static void publish_frame(DecoderState *s) {
    int fw = read_s32(s->frame, AVFRAME_WIDTH_OFF);
    int fh = read_s32(s->frame, AVFRAME_HEIGHT_OFF);
    int ffmt = read_s32(s->frame, AVFRAME_FORMAT_OFF);

    const uint8_t *const *src_data = (const uint8_t *const *)((const uint8_t *)s->frame + AVFRAME_DATA_OFF);
    const int *src_linesize = (const int *)((const uint8_t *)s->frame + AVFRAME_LINESIZE_OFF);
    if (!src_data[0]) return;

    if (!s->crop_verified && s->candidate_crop_h > 0) {
        verify_bottom_padding(s, src_data[0], src_linesize[0], fw, fh, ffmt);
    }

    int use_h = (s->crop_h > 0 && s->crop_h <= fh) ? s->crop_h : fh;
    if (ensure_sws(s, fw, use_h, ffmt) != 0) return;

    pthread_mutex_lock(s->mutex);
    if (s->stop_flag || s->seek_requested) {
        pthread_mutex_unlock(s->mutex);
        return;
    }
    int write_slot = pick_write_slot(s);
    pthread_mutex_unlock(s->mutex);

    uint8_t *dst_buf = s->slots[write_slot];
    if (!dst_buf) return;

    /* Use POSITIVE dst_linesize (FFmpeg 5.0 ARM64 NEON sws_scale has a 32-bit sign-extension bug with negative strides) */
    int dst_stride = s->out_w * 4;
    uint8_t *dst_data[4];
    int dst_linesize[4];
    dst_data[0] = dst_buf;
    dst_data[1] = NULL;
    dst_data[2] = NULL;
    dst_data[3] = NULL;
    dst_linesize[0] = dst_stride;
    dst_linesize[1] = 0;
    dst_linesize[2] = 0;
    dst_linesize[3] = 0;

    sws_scale(s->sws_ctx, src_data, src_linesize, 0, use_h, dst_data, dst_linesize);

    /* Flip vertically in-place via 4x unrolled 64-bit register swaps (out_w is guaranteed even -> stride is 8-byte multiple) */
    size_t words_per_row = (size_t)(s->out_w >> 1);
    size_t unrolled_end = words_per_row & ~(size_t)3;
    int half = s->out_h >> 1;
    for (int y = 0; y < half; y++) {
        uint64_t *top = (uint64_t *)(dst_buf + (size_t)y * (size_t)dst_stride);
        uint64_t *bot = (uint64_t *)(dst_buf + (size_t)(s->out_h - 1 - y) * (size_t)dst_stride);
        size_t x = 0;
        for (; x < unrolled_end; x += 4) {
            uint64_t t0 = top[x];
            uint64_t t1 = top[x + 1];
            uint64_t t2 = top[x + 2];
            uint64_t t3 = top[x + 3];
            uint64_t b0 = bot[x];
            uint64_t b1 = bot[x + 1];
            uint64_t b2 = bot[x + 2];
            uint64_t b3 = bot[x + 3];
            top[x] = b0;
            top[x + 1] = b1;
            top[x + 2] = b2;
            top[x + 3] = b3;
            bot[x] = t0;
            bot[x + 1] = t1;
            bot[x + 2] = t2;
            bot[x + 3] = t3;
        }
        for (; x < words_per_row; x++) {
            uint64_t tmp = top[x];
            top[x] = bot[x];
            bot[x] = tmp;
        }
    }

    pthread_mutex_lock(s->mutex);
    if (!s->stop_flag && !s->seek_requested) {
        s->ready_slot = write_slot;
        s->ready_seq++;
    }
    pthread_mutex_unlock(s->mutex);
}

/* Returns: 1 = decoded frame, 0 = EOF, -1 = error/stop/interrupted */
static int decode_next_frame(DecoderState *s, double *out_pts_sec) {
    while (!s->stop_flag && !s->seek_requested) {
        int ret = avcodec_receive_frame(s->codec_ctx, s->frame);
        if (ret == 0) {
            int64_t pts = read_s64(s->frame, AVFRAME_PTS_OFF);
            if (pts == AV_NOPTS_VALUE) {
                pts = read_s64(s->frame, AVFRAME_PKT_DTS_OFF);
            }
            double sec = pts_to_sec(s, pts);
            if (sec < 0.0) {
                sec = s->have_frame ? (s->last_pts_sec + 0.0333) : 0.0;
            }
            *out_pts_sec = sec;
            return 1;
        }
        if (ret == AVERROR_EOF) {
            return 0;
        }
        if (ret != AVERROR_EAGAIN) {
            return -1;
        }

        /* Need to feed another video packet */
        int fed = 0;
        while (!s->stop_flag && !s->seek_requested) {
            int r = av_read_frame(s->fmt_ctx, s->pkt);
            if (r < 0) {
                /* Flush decoder on EOF */
                avcodec_send_packet(s->codec_ctx, NULL);
                fed = 1;
                break;
            }
            int sidx = read_s32(s->pkt, AVPACKET_STREAM_IDX_OFF);
            if (sidx == s->stream_idx) {
                avcodec_send_packet(s->codec_ctx, s->pkt);
                av_packet_unref(s->pkt);
                fed = 1;
                break;
            }
            av_packet_unref(s->pkt);
        }
        if (!fed) return -1;
    }
    return -1;
}

static void perform_seek(DecoderState *s, double target_sec) {
    if (target_sec < 0.0) target_sec = 0.0;

    int64_t seek_ts = 0;
    if (s->tb_num > 0 && s->tb_den > 0) {
        seek_ts = (int64_t)(target_sec * (double)s->tb_den / (double)s->tb_num);
    }

    av_seek_frame(s->fmt_ctx, s->stream_idx, seek_ts, AVSEEK_FLAG_BACKWARD);
    avcodec_flush_buffers(s->codec_ctx);
    s->have_frame = 0;
    s->eof_reached = 0;
    s->last_pts_sec = target_sec;

    /* Fast-forward from keyframe to target_sec without sws_scale (up to 600 frames for long 8-10s GOPs) */
    double frame_pts = 0.0;
    int has_live_frame = 0;
    for (int i = 0; i < 600 && !s->stop_flag && !s->seek_requested; i++) {
        int dr = decode_next_frame(s, &frame_pts);
        if (dr == 0) {
            s->eof_reached = 1;
            break;
        }
        if (dr != 1) {
            break;
        }
        has_live_frame = 1;
        if (frame_pts >= target_sec - 0.04 || i == 599) {
            break;
        }
        av_frame_unref(s->frame);
        has_live_frame = 0;
    }

    if (has_live_frame) {
        if (!s->stop_flag && !s->seek_requested) {
            s->last_pts_sec = frame_pts;
            s->have_frame = 1;
            publish_frame(s);
        }
        av_frame_unref(s->frame);
    }
}

static void *worker_main(void *arg) {
    DecoderState *s = (DecoderState *)arg;
    int skipped = 0;

    while (1) {
        pthread_mutex_lock(s->mutex);
        double eff_target = 0.0;
        int should_decode = 0;

        while (1) {
            if (s->stop_flag) {
                pthread_mutex_unlock(s->mutex);
                return NULL;
            }

            if (s->seek_requested) {
                double seek_sec = s->seek_target_sec;
                s->seek_requested = 0;
                s->ready_slot = -1;
                pthread_mutex_unlock(s->mutex);
                perform_seek(s, seek_sec);
                skipped = 0;
                break;
            }

            /* Always decode the very first frame immediately so video is ready */
            if (s->paused && s->have_frame) {
                s->wait_reason = WAIT_PAUSED;
                pthread_cond_wait(s->cond, s->mutex);
                s->wait_reason = WAIT_NONE;
                continue;
            }

            double target_sec = s->target_time_sec;

            if (s->eof_reached) {
                /* Sleep idly at 0% CPU once video finishes until seek/restart */
                double spd_scale = s->playback_speed > 1.0 ? s->playback_speed : 1.0;
                double back_thresh = 0.35 * spd_scale;
                double eff_eof_target = target_sec < 0.0 ? 0.0 : target_sec;
                if (eff_eof_target < s->last_pts_sec - back_thresh) {
                    s->ready_slot = -1;
                    pthread_mutex_unlock(s->mutex);
                    perform_seek(s, eff_eof_target);
                    skipped = 0;
                    break;
                }
                s->wait_reason = WAIT_EOF;
                s->wait_pts = s->last_pts_sec;
                pthread_cond_wait(s->cond, s->mutex);
                s->wait_reason = WAIT_NONE;
                continue;
            }

            /* Hold strictly on frame 0 while gameplay + offset has not reached 0.0s yet */
            if (target_sec < 0.0 && s->have_frame) {
                if (s->last_pts_sec > 0.15) {
                    s->ready_slot = -1;
                    pthread_mutex_unlock(s->mutex);
                    perform_seek(s, 0.0);
                    skipped = 0;
                    break;
                }
                s->wait_reason = WAIT_PRESTART;
                pthread_cond_wait(s->cond, s->mutex);
                s->wait_reason = WAIT_NONE;
                continue;
            }

            eff_target = target_sec < 0.0 ? 0.0 : target_sec;

            /* Auto-seek if gameplay jumped backwards or far ahead */
            if (s->have_frame) {
                double spd = s->playback_speed > 0.1 ? s->playback_speed : 1.0;
                double spd_scale = spd > 1.0 ? spd : 1.0;
                double back_thresh = 0.35 * spd_scale;
                double fwd_thresh = 2.5 * spd_scale;
                double diff = eff_target - s->last_pts_sec;
                if (diff < -back_thresh || diff > fwd_thresh) {
                    s->ready_slot = -1;
                    pthread_mutex_unlock(s->mutex);
                    perform_seek(s, eff_target);
                    skipped = 0;
                    break;
                }
                /* Wait until gameplay time catches up to current frame PTS */
                if (diff < -0.008) {
                    int wait_ms = (int)(((-diff) / spd - 0.004) * 1000.0);
                    if (wait_ms < 2) wait_ms = 2;
                    if (wait_ms > 50) wait_ms = 50;
                    s->wait_reason = WAIT_PACING;
                    s->wait_pts = s->last_pts_sec;
                    wait_cond_ms_locked(s, wait_ms);
                    s->wait_reason = WAIT_NONE;
                    continue;
                }
            }

            should_decode = 1;
            pthread_mutex_unlock(s->mutex);
            break;
        }

        if (!should_decode) continue;

        double frame_pts = 0.0;
        int dr = decode_next_frame(s, &frame_pts);
        if (dr == 1) {
            s->last_pts_sec = frame_pts;
            s->have_frame = 1;

            if (s->stop_flag || s->seek_requested) {
                av_frame_unref(s->frame);
                continue;
            }

            /* Skip sws_scale if noticeably behind target time (catch-up) */
            if (frame_pts < eff_target - 0.075 && skipped < 24) {
                skipped++;
                av_frame_unref(s->frame);
                continue;
            }

            skipped = 0;
            publish_frame(s);
            av_frame_unref(s->frame);
        } else if (dr == 0) {
            /* EOF: hold final frame cleanly */
            s->eof_reached = 1;
        } else {
            pthread_mutex_lock(s->mutex);
            if (!s->stop_flag && !s->seek_requested) {
                wait_cond_ms_locked(s, 30);
            }
            pthread_mutex_unlock(s->mutex);
        }
    }
    return NULL;
}

/* ---- Exported C API called from TypeScript ---- */

void *decoder_open(const char *path, int max_height, double initial_seek_sec, double playback_speed, int *out_info) {
    if (out_info) { out_info[0] = 0; out_info[1] = 0; }
    if (!path || max_height < 16) {
        if (out_info) out_info[0] = -1;
        return NULL;
    }

    /* Quiet verbose FFmpeg stderr logs */
    av_log_set_level(16); /* AV_LOG_ERROR */

    DecoderState *s = (DecoderState *)calloc(1, sizeof(DecoderState));
    if (!s) {
        if (out_info) out_info[0] = -2;
        return NULL;
    }

    s->ready_slot = -1;
    s->in_use_slot = -1;
    s->paused = 1;
    s->sws_in_fmt = -1;
    s->cond_clock_id = CLOCK_REALTIME;
    s->playback_speed = normalize_speed(playback_speed);
    if (initial_seek_sec > 0.001) {
        s->target_time_sec = initial_seek_sec;
        s->seek_target_sec = initial_seek_sec;
        s->seek_requested = 1;
    }

    int err = avformat_open_input(&s->fmt_ctx, path, NULL, NULL);
    if (err != 0 || !s->fmt_ctx) {
        if (out_info) { out_info[0] = -3; out_info[1] = err; }
        free(s);
        return NULL;
    }

    err = avformat_find_stream_info(s->fmt_ctx, NULL);
    if (err < 0) {
        if (out_info) { out_info[0] = -4; out_info[1] = err; }
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    void *codec = NULL;
    int sidx = av_find_best_stream(s->fmt_ctx, AVMEDIA_TYPE_VIDEO, -1, -1, &codec, 0);
    if (sidx < 0) {
        if (out_info) { out_info[0] = -5; out_info[1] = sidx; }
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }
    s->stream_idx = sidx;

    void **streams = (void **)read_ptr(s->fmt_ctx, AVFORMAT_STREAMS_OFF);
    void *stream = streams ? streams[sidx] : NULL;
    void *codecpar = stream ? read_ptr(stream, AVSTREAM_CODECPAR_OFF) : NULL;
    if (!streams || !stream || !codecpar) {
        if (out_info) { out_info[0] = -6; out_info[1] = -1; }
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    s->tb_num = read_s32(stream, AVSTREAM_TIMEBASE_NUM_OFF);
    s->tb_den = read_s32(stream, AVSTREAM_TIMEBASE_DEN_OFF);

    int codec_id = read_s32(codecpar, AVCODECPAR_CODEC_ID_OFF);
    s->src_w = read_s32(codecpar, AVCODECPAR_WIDTH_OFF);
    s->src_h = read_s32(codecpar, AVCODECPAR_HEIGHT_OFF);

    if (s->src_w <= 0 || s->src_h <= 0) {
        if (out_info) { out_info[0] = -6; out_info[1] = codec_id; }
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    /* Prefer built-in multi-threaded software decoder for consistent pixel format + universal compatibility */
    void *sw_codec = avcodec_find_decoder(codec_id);
    if (sw_codec) codec = sw_codec;
    if (!codec) {
        if (out_info) { out_info[0] = -7; out_info[1] = codec_id; }
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    s->codec_ctx = avcodec_alloc_context3(codec);
    if (!s->codec_ctx) {
        if (out_info) out_info[0] = -8;
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    err = avcodec_parameters_to_context(s->codec_ctx, codecpar);
    if (err < 0) {
        if (out_info) { out_info[0] = -9; out_info[1] = err; }
        avcodec_free_context(&s->codec_ctx);
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    /* Use 2 decode threads to stay smooth while leaving CPU cores free for gameplay */
    av_opt_set_int(s->codec_ctx, "threads", 2, 0);

    err = avcodec_open2(s->codec_ctx, codec, NULL);
    if (err < 0) {
        if (out_info) { out_info[0] = -10; out_info[1] = err; }
        avcodec_free_context(&s->codec_ctx);
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    /* Detect 16:9 mod-8/mod-16 bottom padding baked into Criware USM/H.264 videos (e.g., 576x328 -> 576x324, 960x544 -> 960x540, 1920x1088 -> 1920x1080) */
    s->crop_h = s->src_h;
    s->candidate_crop_h = 0;
    s->crop_verified = 1;
    if ((s->src_w & 15) == 0 && (s->src_h & 7) == 0) {
        int h16_9 = (s->src_w * 9) / 16;
        int pad = s->src_h - h16_9;
        if ((h16_9 & 1) == 0 && pad >= 2 && pad <= 8) {
            s->candidate_crop_h = h16_9;
            s->crop_h = h16_9;
            s->crop_verified = 0;
        }
    }

    /* Compute proportionally capped even output dimensions using active cropped height */
    double scale = 1.0;
    if (s->crop_h > max_height) {
        double sh = (double)max_height / (double)s->crop_h;
        if (sh < scale) scale = sh;
    }
    if (s->src_w > MAX_OUT_WIDTH) {
        double sw = (double)MAX_OUT_WIDTH / (double)s->src_w;
        if (sw < scale) scale = sw;
    }
    s->out_w = ((int)((double)s->src_w * scale)) & ~1;
    s->out_h = ((int)((double)s->crop_h * scale)) & ~1;
    if (s->out_w < 16) s->out_w = 16;
    if (s->out_h < 16) s->out_h = 16;

    int64_t buf_bytes = (int64_t)s->out_w * (int64_t)s->out_h * 4;
    if (buf_bytes <= 0 || buf_bytes > 2147483647LL) {
        if (out_info) { out_info[0] = -14; out_info[1] = 0; }
        avcodec_free_context(&s->codec_ctx);
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }
    s->buf_size = (int)buf_bytes;

    for (int i = 0; i < NUM_SLOTS; i++) {
        s->slots[i] = (uint8_t *)malloc((size_t)s->buf_size);
        if (!s->slots[i]) {
            if (out_info) out_info[0] = -11;
            for (int j = 0; j < i; j++) free(s->slots[j]);
            avcodec_free_context(&s->codec_ctx);
            avformat_close_input(&s->fmt_ctx);
            free(s);
            return NULL;
        }
    }

    s->pkt = av_packet_alloc();
    s->frame = av_frame_alloc();
    if (!s->pkt || !s->frame) {
        if (out_info) out_info[0] = -12;
        if (s->pkt) av_packet_free(&s->pkt);
        if (s->frame) av_frame_free(&s->frame);
        for (int i = 0; i < NUM_SLOTS; i++) free(s->slots[i]);
        avcodec_free_context(&s->codec_ctx);
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }

    pthread_mutex_init(s->mutex, NULL);

    uint64_t condattr[4];
    int attr_ok = (pthread_condattr_init(condattr) == 0);
    int mono_ok = attr_ok && (pthread_condattr_setclock(condattr, CLOCK_MONOTONIC) == 0);
    int cond_err = pthread_cond_init(s->cond, mono_ok ? condattr : NULL);
    if (attr_ok) pthread_condattr_destroy(condattr);
    if (cond_err != 0) {
        if (out_info) { out_info[0] = -15; out_info[1] = cond_err; }
        pthread_mutex_destroy(s->mutex);
        av_packet_free(&s->pkt);
        av_frame_free(&s->frame);
        for (int i = 0; i < NUM_SLOTS; i++) free(s->slots[i]);
        avcodec_free_context(&s->codec_ctx);
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }
    s->cond_clock_id = mono_ok ? CLOCK_MONOTONIC : CLOCK_REALTIME;

    if (pthread_create(&s->thread, NULL, worker_main, s) != 0) {
        if (out_info) out_info[0] = -13;
        pthread_cond_destroy(s->cond);
        pthread_mutex_destroy(s->mutex);
        av_packet_free(&s->pkt);
        av_frame_free(&s->frame);
        for (int i = 0; i < NUM_SLOTS; i++) free(s->slots[i]);
        avcodec_free_context(&s->codec_ctx);
        avformat_close_input(&s->fmt_ctx);
        free(s);
        return NULL;
    }
    s->thread_running = 1;

    if (out_info) {
        out_info[0] = s->out_w;
        out_info[1] = s->out_h;
        out_info[2] = s->src_w;
        out_info[3] = s->crop_h;
        out_info[4] = s->buf_size;
    }

    return s;
}

void decoder_set_speed(void *handle, double speed) {
    if (!handle) return;
    DecoderState *s = (DecoderState *)handle;
    double norm = normalize_speed(speed);
    pthread_mutex_lock(s->mutex);
    s->playback_speed = norm;
    if (s->wait_reason == WAIT_PACING || s->wait_reason == WAIT_EOF) {
        pthread_cond_signal(s->cond);
    }
    pthread_mutex_unlock(s->mutex);
}

void decoder_set_paused(void *handle, int paused) {
    if (!handle) return;
    DecoderState *s = (DecoderState *)handle;
    int new_paused = paused ? 1 : 0;
    pthread_mutex_lock(s->mutex);
    int was_paused = s->paused;
    s->paused = new_paused;
    if (!new_paused && (was_paused || s->wait_reason == WAIT_PAUSED)) {
        pthread_cond_signal(s->cond);
    }
    pthread_mutex_unlock(s->mutex);
}

void decoder_set_target_time(void *handle, double time_sec) {
    if (!handle) return;
    DecoderState *s = (DecoderState *)handle;
    pthread_mutex_lock(s->mutex);
    s->target_time_sec = time_sec;
    if (s->wait_reason != WAIT_NONE && s->wait_reason != WAIT_PAUSED) {
        pthread_cond_signal(s->cond);
    }
    pthread_mutex_unlock(s->mutex);
}

void decoder_seek(void *handle, double time_sec) {
    if (!handle) return;
    DecoderState *s = (DecoderState *)handle;
    pthread_mutex_lock(s->mutex);
    s->ready_slot = -1;
    s->target_time_sec = time_sec;
    s->seek_target_sec = time_sec;
    s->seek_requested = 1;
    pthread_cond_signal(s->cond);
    pthread_mutex_unlock(s->mutex);
}

void *decoder_poll_frame(void *handle, double target_time_sec, int paused, int *out_slot) {
    if (!handle) return NULL;
    DecoderState *s = (DecoderState *)handle;
    void *ptr = NULL;
    int new_paused = paused ? 1 : 0;

    pthread_mutex_lock(s->mutex);
    int was_paused = s->paused;
    s->paused = new_paused;
    s->target_time_sec = target_time_sec;

    int should_wake = 0;
    if (!new_paused) {
        double spd_scale = s->playback_speed > 1.0 ? s->playback_speed : 1.0;
        double back_thresh = 0.35 * spd_scale;
        double fwd_thresh = 2.5 * spd_scale;
        if (was_paused || s->wait_reason == WAIT_PAUSED) {
            should_wake = 1;
        } else if (s->wait_reason == WAIT_PRESTART) {
            if (target_time_sec >= 0.0) should_wake = 1;
        } else if (s->wait_reason == WAIT_EOF) {
            double eff_eof = target_time_sec < 0.0 ? 0.0 : target_time_sec;
            if (eff_eof < s->wait_pts - back_thresh) should_wake = 1;
        } else if (s->wait_reason == WAIT_PACING) {
            double eff = target_time_sec < 0.0 ? 0.0 : target_time_sec;
            double diff = eff - s->wait_pts;
            if (diff >= -0.008 || diff < -back_thresh || diff > fwd_thresh) should_wake = 1;
        }
    }
    if (should_wake) {
        pthread_cond_signal(s->cond);
    }

    if (!s->seek_requested && s->ready_slot >= 0 && s->ready_seq != s->consumed_seq) {
        s->in_use_slot = s->ready_slot;
        s->consumed_seq = s->ready_seq;
        ptr = s->slots[s->in_use_slot];
        if (out_slot) *out_slot = s->in_use_slot;
    }
    pthread_mutex_unlock(s->mutex);

    return ptr;
}

void decoder_release_frame(void *handle, int slot) {
    if (!handle) return;
    DecoderState *s = (DecoderState *)handle;
    pthread_mutex_lock(s->mutex);
    if (s->in_use_slot == slot) {
        s->in_use_slot = -1;
    }
    pthread_mutex_unlock(s->mutex);
}

void decoder_close(void *handle) {
    if (!handle) return;
    DecoderState *s = (DecoderState *)handle;

    pthread_mutex_lock(s->mutex);
    s->stop_flag = 1;
    pthread_cond_signal(s->cond);
    pthread_mutex_unlock(s->mutex);

    if (s->thread_running) {
        pthread_join(s->thread, NULL);
        s->thread_running = 0;
    }

    pthread_cond_destroy(s->cond);
    pthread_mutex_destroy(s->mutex);

    if (s->sws_ctx) sws_freeContext(s->sws_ctx);
    if (s->frame) av_frame_free(&s->frame);
    if (s->pkt) av_packet_free(&s->pkt);
    if (s->codec_ctx) avcodec_free_context(&s->codec_ctx);
    if (s->fmt_ctx) avformat_close_input(&s->fmt_ctx);
    for (int i = 0; i < NUM_SLOTS; i++) {
        if (s->slots[i]) free(s->slots[i]);
    }
    free(s);
}
`;

interface NativeDecoderBindings {
    cmodule: CModule;
    open: NativeFunction<NativePointer, [NativePointer, number, number, number, NativePointer]>;
    setSpeed: NativeFunction<void, [NativePointer, number]>;
    setPaused: NativeFunction<void, [NativePointer, number]>;
    setTargetTime: NativeFunction<void, [NativePointer, number]>;
    seek: NativeFunction<void, [NativePointer, number]>;
    pollFrame: NativeFunction<NativePointer, [NativePointer, number, number, NativePointer]>;
    releaseFrame: NativeFunction<void, [NativePointer, number]>;
    close: NativeFunction<void, [NativePointer]>;
}

let cachedBindings: NativeDecoderBindings | null = null;
let bindingsInitFailed = false;

function loadModule(name: string): Module {
    const existing = Process.findModuleByName(name);
    if (existing) return existing;

    const anchor = Process.findModuleByName("libil2cpp.so") ?? Process.findModuleByName("libunity.so") ?? Process.findModuleByName("libmain.so");
    if (anchor) {
        const lastSlash = anchor.path.lastIndexOf("/");
        if (lastSlash !== -1) {
            const fullPath = anchor.path.substring(0, lastSlash + 1) + name;
            try {
                return Module.load(fullPath);
            } catch {
                // fallback to bare soname
            }
        }
    }
    return Module.load(name);
}

function getBindings(): NativeDecoderBindings | null {
    if (cachedBindings) return cachedBindings;
    if (bindingsInitFailed) return null;

    if (!Platform.isPlatformAndroid() || Process.arch !== "arm64") {
        Logger.warn(`[AndroidFfmpegDecoder] Unsupported platform/arch: ${Process.platform}/${Process.arch} (supported: Android arm64)`);
        bindingsInitFailed = true;
        return null;
    }

    try {
        const libc = loadModule("libc.so");
        const avutil = loadModule("libavutil.so");
        loadModule("libswresample.so");
        const swscale = loadModule("libswscale.so");
        const avcodec = loadModule("libavcodec.so");
        const avformat = loadModule("libavformat.so");

        const symbols: Record<string, NativePointer> = {
            calloc: libc.getExportByName("calloc"),
            malloc: libc.getExportByName("malloc"),
            free: libc.getExportByName("free"),
            pthread_create: libc.getExportByName("pthread_create"),
            pthread_join: libc.getExportByName("pthread_join"),
            pthread_mutex_init: libc.getExportByName("pthread_mutex_init"),
            pthread_mutex_destroy: libc.getExportByName("pthread_mutex_destroy"),
            pthread_mutex_lock: libc.getExportByName("pthread_mutex_lock"),
            pthread_mutex_unlock: libc.getExportByName("pthread_mutex_unlock"),
            pthread_condattr_init: libc.getExportByName("pthread_condattr_init"),
            pthread_condattr_setclock: libc.getExportByName("pthread_condattr_setclock"),
            pthread_condattr_destroy: libc.getExportByName("pthread_condattr_destroy"),
            pthread_cond_init: libc.getExportByName("pthread_cond_init"),
            pthread_cond_destroy: libc.getExportByName("pthread_cond_destroy"),
            pthread_cond_wait: libc.getExportByName("pthread_cond_wait"),
            pthread_cond_timedwait: libc.getExportByName("pthread_cond_timedwait"),
            pthread_cond_signal: libc.getExportByName("pthread_cond_signal"),
            clock_gettime: libc.getExportByName("clock_gettime"),

            avformat_open_input: avformat.getExportByName("avformat_open_input"),
            avformat_find_stream_info: avformat.getExportByName("avformat_find_stream_info"),
            avformat_close_input: avformat.getExportByName("avformat_close_input"),
            av_find_best_stream: avformat.getExportByName("av_find_best_stream"),
            av_read_frame: avformat.getExportByName("av_read_frame"),
            av_seek_frame: avformat.getExportByName("av_seek_frame"),

            avcodec_find_decoder: avcodec.getExportByName("avcodec_find_decoder"),
            avcodec_alloc_context3: avcodec.getExportByName("avcodec_alloc_context3"),
            avcodec_parameters_to_context: avcodec.getExportByName("avcodec_parameters_to_context"),
            avcodec_open2: avcodec.getExportByName("avcodec_open2"),
            avcodec_free_context: avcodec.getExportByName("avcodec_free_context"),
            avcodec_flush_buffers: avcodec.getExportByName("avcodec_flush_buffers"),
            avcodec_send_packet: avcodec.getExportByName("avcodec_send_packet"),
            avcodec_receive_frame: avcodec.getExportByName("avcodec_receive_frame"),
            av_packet_alloc: avcodec.getExportByName("av_packet_alloc"),
            av_packet_free: avcodec.getExportByName("av_packet_free"),
            av_packet_unref: avcodec.getExportByName("av_packet_unref"),

            av_frame_alloc: avutil.getExportByName("av_frame_alloc"),
            av_frame_free: avutil.getExportByName("av_frame_free"),
            av_frame_unref: avutil.getExportByName("av_frame_unref"),
            av_opt_set_int: avutil.getExportByName("av_opt_set_int"),
            av_log_set_level: avutil.getExportByName("av_log_set_level"),

            sws_getContext: swscale.getExportByName("sws_getContext"),
            sws_scale: swscale.getExportByName("sws_scale"),
            sws_freeContext: swscale.getExportByName("sws_freeContext")
        };

        const cmodule = new CModule(DECODER_C_SOURCE, symbols);
        cachedBindings = {
            cmodule,
            open: new NativeFunction(cmodule.decoder_open, "pointer", ["pointer", "int", "double", "double", "pointer"]),
            setSpeed: new NativeFunction(cmodule.decoder_set_speed, "void", ["pointer", "double"]),
            setPaused: new NativeFunction(cmodule.decoder_set_paused, "void", ["pointer", "int"]),
            setTargetTime: new NativeFunction(cmodule.decoder_set_target_time, "void", ["pointer", "double"]),
            seek: new NativeFunction(cmodule.decoder_seek, "void", ["pointer", "double"]),
            pollFrame: new NativeFunction(cmodule.decoder_poll_frame, "pointer", ["pointer", "double", "int", "pointer"]),
            releaseFrame: new NativeFunction(cmodule.decoder_release_frame, "void", ["pointer", "int"]),
            close: new NativeFunction(cmodule.decoder_close, "void", ["pointer"])
        };

        Logger.debug("[AndroidFfmpegDecoder] Native CModule compiled and FFmpeg bindings initialized");
        return cachedBindings;
    } catch (error) {
        Logger.error(`[AndroidFfmpegDecoder] Failed to initialize FFmpeg CModule: ${error}`);
        bindingsInitFailed = true;
        return null;
    }
}

export class AndroidFfmpegDecoder implements IVideoDecoder {
    private handle: NativePointer = ptr(0);
    private _width = 0;
    private _height = 0;
    private _sourceWidth = 0;
    private _sourceHeight = 0;
    private _byteLength = 0;

    private readonly slotOutBuf = Memory.alloc(4);
    private readonly frameHandle: VideoFrameHandle = {
        data: ptr(0),
        byteLength: 0,
        slot: -1
    };

    get width(): number {
        return this._width;
    }

    get height(): number {
        return this._height;
    }

    get sourceWidth(): number {
        return this._sourceWidth;
    }

    get sourceHeight(): number {
        return this._sourceHeight;
    }

    open(filePath: string, options: VideoOpenOptions): boolean {
        this.close();

        const bindings = getBindings();
        if (!bindings) return false;

        const pathBuf = Memory.allocUtf8String(filePath);
        const infoBuf = Memory.alloc(20);
        const initialSeek = options.initialTime && options.initialTime > 0 ? options.initialTime : 0;
        const speed = options.playbackSpeed && Number.isFinite(options.playbackSpeed) && options.playbackSpeed > 0 ? options.playbackSpeed : 1.0;
        const handle = bindings.open(pathBuf, options.maxHeight, initialSeek, speed, infoBuf);

        if (handle.isNull()) {
            Logger.warn(`[AndroidFfmpegDecoder::open] Failed to open video (step=${infoBuf.readS32()}, code=${infoBuf.add(4).readS32()}): ${filePath}`);
            return false;
        }

        this.handle = handle;
        this._width = infoBuf.readS32();
        this._height = infoBuf.add(4).readS32();
        this._sourceWidth = infoBuf.add(8).readS32();
        this._sourceHeight = infoBuf.add(12).readS32();
        this._byteLength = infoBuf.add(16).readS32();

        Logger.debug(`[AndroidFfmpegDecoder::open] Opened ${this._sourceWidth}x${this._sourceHeight} -> ${this._width}x${this._height} (speed=${speed}x)`);
        return true;
    }

    setPlaybackSpeed(speed: number): void {
        if (this.handle.isNull() || !cachedBindings) return;
        const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1.0;
        cachedBindings.setSpeed(this.handle, safeSpeed);
    }

    setPaused(paused: boolean): void {
        if (this.handle.isNull() || !cachedBindings) return;
        cachedBindings.setPaused(this.handle, paused ? 1 : 0);
    }

    setTargetTime(timeSec: number): void {
        if (this.handle.isNull() || !cachedBindings) return;
        cachedBindings.setTargetTime(this.handle, timeSec);
    }

    seek(timeSec: number): void {
        if (this.handle.isNull() || !cachedBindings) return;
        cachedBindings.seek(this.handle, timeSec);
    }

    pollFrame(targetTimeSec: number, paused: boolean): VideoFrameHandle | null {
        if (this.handle.isNull() || !cachedBindings) return null;
        const dataPtr = cachedBindings.pollFrame(this.handle, targetTimeSec, paused ? 1 : 0, this.slotOutBuf);
        if (dataPtr.isNull()) return null;

        this.frameHandle.data = dataPtr;
        this.frameHandle.byteLength = this._byteLength;
        this.frameHandle.slot = this.slotOutBuf.readS32();
        return this.frameHandle;
    }

    releaseFrame(slot: number): void {
        if (this.handle.isNull() || !cachedBindings) return;
        cachedBindings.releaseFrame(this.handle, slot);
    }

    close(): void {
        if (this.handle.isNull() || !cachedBindings) return;
        const h = this.handle;
        this.handle = ptr(0);
        cachedBindings.close(h);
        this._width = 0;
        this._height = 0;
        this._sourceWidth = 0;
        this._sourceHeight = 0;
        this._byteLength = 0;
        this.frameHandle.data = ptr(0);
        this.frameHandle.byteLength = 0;
        this.frameHandle.slot = -1;
    }
}
