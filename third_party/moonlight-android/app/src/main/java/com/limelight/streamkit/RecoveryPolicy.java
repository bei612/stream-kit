package com.limelight.streamkit;

import java.util.concurrent.ThreadLocalRandom;

/** Main-looper backoff shared by startup, media, and authority recovery. */
final class RecoveryPolicy {
  private static final long[] DELAYS_MS = {1000, 2000, 4000, 8000, 15000, 30000, 60000};
  private int index;

  long nextDelay() {
    long cap = DELAYS_MS[index];
    index = Math.min(index + 1, DELAYS_MS.length - 1);
    return ThreadLocalRandom.current().nextLong(cap * 9 / 10, cap + 1);
  }

  void reset() { index = 0; }

  static boolean rejoinRequired(ManagedApi.Failure failure) {
    return failure.status == 401 && "CONNECTION_UNAUTHORIZED".equals(failure.code);
  }

  static boolean transientFailure(ManagedApi.Failure failure) {
    if ("INVALID_PROTOCOL_RESPONSE".equals(failure.code)) return false;
    if (failure.status == 409) return "SESSION_CONFLICT".equals(failure.code);
    switch (failure.status) {
      case 0: case 408: case 429: case 500: case 502: case 503: case 504:
        return true;
      default:
        return false;
    }
  }
}
