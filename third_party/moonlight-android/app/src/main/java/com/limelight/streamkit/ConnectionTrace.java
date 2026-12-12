package com.limelight.streamkit;

import java.util.EnumSet;
import java.util.concurrent.atomic.AtomicBoolean;

/** Main-thread owner of diagnostics for one attempt on the existing viewing connection. */
final class ConnectionTrace {
  enum Path { NEW_CONNECTION, RETAINED_PEER, REBUILT_PEER, AUTHORITY_ONLY }
  enum Stage { BEGIN, TRANSPORT_READY, AUTHORITY_CONFIRMED, CONTROL_READY, MICROPHONE_LIVE, SURFACE_SWAPPED }

  interface Listener {
    void event(Attempt attempt, Stage stage, ConnectionAuthority current, long elapsedMs);
  }

  static final class Attempt {
    final long number;
    final Path path;
    final long startedAt;
    final long previousEpoch;
    private final String sessionId, connectionId;
    private final EnumSet<Stage> stages = EnumSet.noneOf(Stage.class);
    final AtomicBoolean swapReported = new AtomicBoolean();

    Attempt(long number, Path path, ConnectionAuthority current, long startedAt) {
      this.number = number;
      this.path = path;
      this.startedAt = startedAt;
      this.previousEpoch = current.controlEpoch;
      this.sessionId = current.sessionId;
      this.connectionId = current.connectionId;
    }

    boolean matches(ConnectionAuthority current) {
      return current != null && sessionId.equals(current.sessionId) && connectionId.equals(current.connectionId);
    }
  }

  private final Listener listener;
  private long count;
  private Attempt active;

  ConnectionTrace(Listener listener) {
    this.listener = listener;
  }

  void begin(Path path, ConnectionAuthority current, long now) {
    if (current == null) return;
    long startedAt = path == Path.REBUILT_PEER && active != null && active.matches(current)
        && active.path != Path.NEW_CONNECTION && !active.stages.contains(Stage.SURFACE_SWAPPED)
        ? active.startedAt : now;
    active = new Attempt(++count, path, current, startedAt);
    record(Stage.BEGIN, current, now);
  }

  void authorityExpired(ConnectionAuthority current, long now) {
    if (active == null || (active.stages.contains(Stage.AUTHORITY_CONFIRMED)
        && (active.path == Path.AUTHORITY_ONLY || active.stages.contains(Stage.SURFACE_SWAPPED))))
      begin(Path.AUTHORITY_ONLY, current, now);
  }

  void record(Stage stage, ConnectionAuthority current, long time) {
    if (active != null && active.matches(current) && active.stages.add(stage))
      listener.event(active, stage, current, Math.max(0, time - active.startedAt));
  }

  Attempt presentation() {
    return active != null && active.path != Path.AUTHORITY_ONLY ? active : null;
  }

  void surfaceSwapped(Attempt attempt, ConnectionAuthority current, long epoch, long time) {
    if (active != attempt || !active.matches(current)) return;
    if (current.controlEpoch == epoch)
      record(Stage.SURFACE_SWAPPED, current, time);
    else
      active.swapReported.set(false);
  }

  void clear() {
    active = null;
  }
}
