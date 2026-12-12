package com.limelight.streamkit;

import static org.junit.Assert.*;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Test;
import org.webrtc.RTCStats;
import org.webrtc.RTCStatsReport;

public class ReceiverHealthTest {
  private final ReceiverHealth health = new ReceiverHealth();
  private final SessionContinuity.VideoPresentation playback = new SessionContinuity.VideoPresentation();
  private final List<String> messages = new ArrayList<>();
  private int keys;
  private final ReceiverHealth.Listener events = new ReceiverHealth.Listener() {
    @Override public void keyFrame(long at) { keys++; }
    @Override public void feedback(byte[] bytes) {
      assertTrue(bytes.length <= 512);
      messages.add(new String(bytes, StandardCharsets.US_ASCII));
    }
  };

  private ReceiverHealth.Sample sample(long ms, int n) {
    RTCStatsReport report = new RTCStatsReport(ms * 1000, Map.of(
        "video", new RTCStats(ms * 1000, "inbound-rtp", "video", Map.of(
            "kind", "video", "transportId", "path", "packetsReceived", 97 * n, "packetsLost", 3 * n,
            "bytesReceived", 875000L * n, "framesReceived", n * 30, "framesDecoded", n * 28,
            "jitter", .025, "keyFramesDecoded", n)),
        "audio", new RTCStats(ms * 1000, "inbound-rtp", "audio", Map.of(
            "kind", "audio", "jitterBufferEmittedCount", 100 * n, "jitterBufferDelay", n * .5)),
        "path", new RTCStats(ms * 1000, "transport", "path", Map.of("selectedCandidatePairId", "pair")),
        "pair", new RTCStats(ms * 1000, "candidate-pair", "pair",
            Map.of("currentRoundTripTime", .085, "availableIncomingBitrate", 7500000L))));
    return new ReceiverHealth.Sample(report, ms, playback, 30);
  }

  @Test public void intervalCountersAndSelectedTransportArePerPeer() throws Exception {
    health.complete(health.begin(100), sample(100, 1), false, events);
    assertTrue(messages.isEmpty());
    for (int i = 0; i < 27; i++) playback.presented(900);
    health.complete(health.begin(1100), sample(1100, 2), false, events);
    JSONObject stats = new JSONObject(messages.get(0));
    assertEquals(3.0, stats.getDouble("loss_pct"), .001);
    assertEquals(7000, stats.getInt("kbps"));
    assertEquals(7500, stats.getInt("available_kbps"));
    assertEquals(85, stats.getInt("rtt_ms"));
    assertEquals(25, stats.getInt("jitter_ms"));
    assertEquals(5, stats.getInt("audio_buffer_ms"));
    assertEquals(-1, stats.getInt("jitter_buffer_ms"));
    assertEquals(30, stats.getInt("received_fps"));
    assertEquals(28, stats.getInt("decoded_fps"));
    assertEquals(27, stats.getInt("presented_fps"));
    assertEquals(200, stats.getInt("freeze_ms"));
    assertTrue(health.receivedVideo());
    assertFalse(stats.getBoolean("recovering"));
    assertEquals(1, keys);
  }

  @Test public void handoverDropsStaleCallbacksAndDoesNotFloodFeedback() throws Exception {
    long stale = health.begin(100);
    health.reset();
    health.complete(health.begin(150), sample(150, 1), true, events);
    health.complete(stale, sample(200, 2), true, events);
    assertFalse(health.receivedVideo());
    assertEquals(250, health.untilNext(150, true));
    assertEquals(1000, health.untilNext(150, false));
    for (int i = 1; i <= 4; i++) {
      long now = 150 + i * 250;
      health.complete(health.begin(now), sample(now, i + 1), true, events);
    }
    assertEquals(1, messages.size());
    assertTrue(new JSONObject(messages.get(0)).getBoolean("recovering"));
    assertTrue(health.receivedVideo());
    assertEquals(1150, health.lastPacketAt());
  }
}
