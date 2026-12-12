package com.limelight.streamkit;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.webrtc.RTCStats;
import org.webrtc.RTCStatsReport;

/** One peer's unprivileged feedback. No candidate, network address or remote identifier leaves the peer. */
final class ReceiverHealth {
  static final long PLAYING_MS = 1000, PROBING_MS = 250;
  private Sample previous;
  private long sampledAt = -1;
  private long reportedAt = -1;
  private long generation;
  private boolean pending;
  private boolean traffic;
  private long lastPacketAt = -1;

  void reset() {
    generation++;
    previous = null;
    sampledAt = -1;
    pending = traffic = false;
  }

  boolean receivedVideo() { return traffic; }
  long lastPacketAt() { return lastPacketAt; }

  long untilNext(long now, boolean probing) {
    long interval = probing ? PROBING_MS : PLAYING_MS;
    if (pending) return interval;
    return sampledAt < 0 ? 0 : Math.max(0, sampledAt + interval - now);
  }

  long begin(long now) {
    pending = true;
    sampledAt = now;
    return generation;
  }

  interface Listener {
    void keyFrame(long at);
    void feedback(byte[] bytes);
  }

  void complete(long request, Sample next, boolean recovering, Listener listener) {
    if (request != generation) return;
    pending = false;
    Sample before = previous;
    previous = next;
    if (before == null || before.video == null || next.video == null
        || !next.video.getId().equals(before.video.getId()) || next.time <= before.time) return;
    if (delta(next.video, before.video, "packetsReceived") > 0) {
      lastPacketAt = next.time;
      traffic = true;
    }
    if (delta(next.video, before.video, "keyFramesDecoded") > 0)
      listener.keyFrame(next.time);
    if (reportedAt >= 0 && next.time - reportedAt < PLAYING_MS) return;
    reportedAt = next.time;
    byte[] message = next.feedback(before, recovering).getBytes(StandardCharsets.US_ASCII);
    if (message.length <= 512) listener.feedback(message);
  }

  private static double number(RTCStats stats, String key) {
    if (stats == null) return -1;
    Object value = stats.getMembers().get(key);
    if (!(value instanceof Number)) return -1;
    double n = ((Number) value).doubleValue();
    return n >= 0 && n <= 9007199254740991d ? n : -1;
  }

  private static double delta(RTCStats next, RTCStats old, String key) {
    double previous = number(old, key), current = number(next, key);
    return previous < 0 || current < previous ? -1 : current - previous;
  }

  private static long scaled(double value, double multiplier) {
    return value < 0 ? -1 : Math.round(value * multiplier);
  }

  private static long bufferMs(RTCStats next, RTCStats old) {
    if (next == null || old == null || !next.getId().equals(old.getId())) return -1;
    double count = delta(next, old, "jitterBufferEmittedCount");
    return count > 0 ? scaled(delta(next, old, "jitterBufferDelay"), 1000 / count) : -1;
  }

  static final class Sample {
    final long time, presented, freezeMs;
    final int targetFps;
    final RTCStats video, audio, pair;

    Sample(RTCStatsReport report, long time, SessionContinuity.VideoPresentation playback, int targetFps) {
      this.time = time;
      this.targetFps = targetFps;
      presented = playback.frameCount();
      freezeMs = playback.sinceLastFrame(time);
      Map<String, RTCStats> stats = report.getStatsMap();
      RTCStats inbound = null, sound = null, nominated = null;
      for (RTCStats stat : stats.values()) {
        Map<String, Object> fields = stat.getMembers();
        if ("inbound-rtp".equals(stat.getType())) {
          Object kind = fields.getOrDefault("kind", fields.get("mediaType"));
          if ("video".equals(kind) && number(stat, "packetsReceived") > number(inbound, "packetsReceived"))
            inbound = stat;
          else if ("audio".equals(kind)) sound = stat;
        } else if ("candidate-pair".equals(stat.getType()) && Boolean.TRUE.equals(fields.get("nominated"))
            && "succeeded".equals(fields.get("state"))) nominated = stat;
      }
      video = inbound;
      audio = sound;
      Object transportId = video == null ? null : video.getMembers().get("transportId");
      RTCStats transport = transportId instanceof String ? stats.get(transportId) : null;
      Object pairId = transport == null ? null : transport.getMembers().get("selectedCandidatePairId");
      RTCStats selected = pairId instanceof String ? stats.get(pairId) : null;
      pair = selected != null ? selected : nominated;
    }

    String feedback(Sample before, boolean recovering) {
      double perSecond = 1000d / (time - before.time);
      double received = delta(video, before.video, "packetsReceived");
      double lost = delta(video, before.video, "packetsLost");
      double loss = lost < 0 || received < 0 || lost + received == 0
          ? -1 : Math.round(lost * 10000 / (received + lost)) / 100d;
      return "{\"v\":1,\"loss_pct\":" + loss
          + ",\"jitter_ms\":" + scaled(number(video, "jitter"), 1000)
          + ",\"rtt_ms\":" + scaled(number(pair, "currentRoundTripTime"), 1000)
          + ",\"kbps\":" + scaled(delta(video, before.video, "bytesReceived"), perSecond * .008)
          + ",\"available_kbps\":" + Math.max(0, scaled(number(pair, "availableIncomingBitrate"), .001))
          + ",\"presented_fps\":" + scaled(presented - before.presented, perSecond)
          + ",\"received_fps\":" + scaled(delta(video, before.video, "framesReceived"), perSecond)
          + ",\"decoded_fps\":" + scaled(delta(video, before.video, "framesDecoded"), perSecond)
          + ",\"target_fps\":" + targetFps
          + ",\"freeze_ms\":" + freezeMs
          + ",\"jitter_buffer_ms\":" + bufferMs(video, before.video)
          + ",\"audio_buffer_ms\":" + bufferMs(audio, before.audio)
          + ",\"recovering\":" + recovering + "}";
    }
  }
}
