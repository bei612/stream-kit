package com.limelight.streamkit;

import android.media.AudioFormat;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** Manual gain on the existing WebRTC capture buffer, before encoding. */
final class MicrophoneGain {
  static final int DEFAULT_DB = 8;
  static final int MAX_DB = 25;
  private static final int PEAK_LIMIT = 30_000;
  private static final float LIMITER_RELEASE = 0.05f;
  private volatile float multiplier = 1f;
  // The audio capture thread alone owns the limiter state.
  private float limitedMultiplier = Float.POSITIVE_INFINITY;

  static int clampDb(int db) {
    return Math.max(0, Math.min(MAX_DB, db));
  }

  void setDb(int db) {
    multiplier = (float) Math.pow(10.0, clampDb(db) / 20.0);
  }

  long process(ByteBuffer buffer, int format, int channels, int rate, int bytesRead, long timestamp) {
    float requested = multiplier;
    if (requested == 1f) {
      limitedMultiplier = Float.POSITIVE_INFINITY;
      return timestamp;
    }
    if (format != AudioFormat.ENCODING_PCM_16BIT || bytesRead < Short.BYTES || buffer.isReadOnly())
      return timestamp;

    int bytes = Math.min(bytesRead, buffer.limit());
    ByteOrder originalOrder = buffer.order();
    buffer.order(ByteOrder.LITTLE_ENDIAN);
    int peak = 0;
    for (int index = 0; index + 1 < bytes; index += Short.BYTES)
      peak = Math.max(peak, Math.abs((int) buffer.getShort(index)));

    float ceiling = peak == 0 ? requested : Math.min(requested, (float) PEAK_LIMIT / peak);
    if (limitedMultiplier < ceiling)
      limitedMultiplier += (ceiling - limitedMultiplier) * LIMITER_RELEASE;
    else
      limitedMultiplier = ceiling;

    for (int index = 0; index + 1 < bytes; index += Short.BYTES)
      buffer.putShort(index, (short) Math.round(buffer.getShort(index) * limitedMultiplier));
    buffer.order(originalOrder);
    return timestamp;
  }
}
