package com.limelight.streamkit;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class ConnectionTraceTest {
  private final List<String> events = new ArrayList<>();
  private final ConnectionTrace trace = new ConnectionTrace((attempt, stage, current, elapsed) ->
      events.add(attempt.path + "/" + stage + "/" + current.sessionId + "/" + current.connectionId
          + "/" + current.controlEpoch + "/" + elapsed));

  @Test
  public void startupAndRetainedTransportEachReportOnlyOneSurfaceFrame() {
    ConnectionAuthority current = connection("session", "connection", 3);
    trace.begin(ConnectionTrace.Path.NEW_CONNECTION, current, 10);
    ConnectionTrace.Attempt launch = trace.presentation();
    trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, current, 80);
    trace.record(ConnectionTrace.Stage.TRANSPORT_READY, current, 100);
    trace.record(ConnectionTrace.Stage.CONTROL_READY, current, 105);
    trace.surfaceSwapped(launch, current, 3, 130);
    trace.surfaceSwapped(launch, current, 3, 145);
    trace.begin(ConnectionTrace.Path.RETAINED_PEER, current, 2000);
    ConnectionTrace.Attempt retained = trace.presentation();
    trace.record(ConnectionTrace.Stage.TRANSPORT_READY, current, 2300);
    trace.surfaceSwapped(launch, current, 3, 2305);
    trace.surfaceSwapped(retained, current, 3, 2320);
    trace.authorityExpired(current, 2325);
    trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, current, 2330);
    trace.record(ConnectionTrace.Stage.CONTROL_READY, current, 2360);
    assertEquals(List.of(
        "NEW_CONNECTION/BEGIN/session/connection/3/0",
        "NEW_CONNECTION/AUTHORITY_CONFIRMED/session/connection/3/70",
        "NEW_CONNECTION/TRANSPORT_READY/session/connection/3/90",
        "NEW_CONNECTION/CONTROL_READY/session/connection/3/95",
        "NEW_CONNECTION/SURFACE_SWAPPED/session/connection/3/120",
        "RETAINED_PEER/BEGIN/session/connection/3/0",
        "RETAINED_PEER/TRANSPORT_READY/session/connection/3/300",
        "RETAINED_PEER/SURFACE_SWAPPED/session/connection/3/320",
        "RETAINED_PEER/AUTHORITY_CONFIRMED/session/connection/3/330",
        "RETAINED_PEER/CONTROL_READY/session/connection/3/360"), events);
  }

  @Test
  public void rebuildPreservesOutageStartAndRejectsAnOlderPeerOrEpoch() {
    ConnectionAuthority older = connection("session", "connection", 5);
    ConnectionAuthority current = connection("session", "connection", 6);
    trace.begin(ConnectionTrace.Path.RETAINED_PEER, older, 100);
    ConnectionTrace.Attempt retained = trace.presentation();
    trace.begin(ConnectionTrace.Path.REBUILT_PEER, older, 5100);
    ConnectionTrace.Attempt rebuilt = trace.presentation();
    rebuilt.swapReported.set(true);
    trace.surfaceSwapped(retained, current, 6, 5200);
    trace.surfaceSwapped(rebuilt, current, 5, 5210);
    assertFalse(rebuilt.swapReported.get());
    trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, current, 5250);
    trace.surfaceSwapped(rebuilt, current, 6, 5275);
    trace.clear();
    trace.surfaceSwapped(rebuilt, current, 6, 5300);
    ConnectionAuthority newConnection = connection("session", "new", 7);
    trace.begin(ConnectionTrace.Path.NEW_CONNECTION, newConnection, 6000);
    trace.surfaceSwapped(rebuilt, newConnection, 7, 6030);
    assertEquals(List.of(
        "RETAINED_PEER/BEGIN/session/connection/5/0",
        "REBUILT_PEER/BEGIN/session/connection/5/5000",
        "REBUILT_PEER/AUTHORITY_CONFIRMED/session/connection/6/5150",
        "REBUILT_PEER/SURFACE_SWAPPED/session/connection/6/5175",
        "NEW_CONNECTION/BEGIN/session/new/7/0"), events);
  }

  @Test
  public void authorityOnlyRecoveryDoesNotClaimAReplacementMediaFrame() {
    ConnectionAuthority authority = connection("session", "connection", 1);
    trace.begin(ConnectionTrace.Path.NEW_CONNECTION, authority, 12);
    trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, authority, 20);
    trace.surfaceSwapped(trace.presentation(), authority, 1, 90);
    trace.authorityExpired(authority, 100);
    assertNull(trace.presentation());
    trace.authorityExpired(authority, 110);
    trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, authority, 130);
    trace.record(ConnectionTrace.Stage.CONTROL_READY, authority, 150);
    assertEquals(List.of(
        "NEW_CONNECTION/BEGIN/session/connection/1/0",
        "NEW_CONNECTION/AUTHORITY_CONFIRMED/session/connection/1/8",
        "NEW_CONNECTION/SURFACE_SWAPPED/session/connection/1/78",
        "AUTHORITY_ONLY/BEGIN/session/connection/1/0",
        "AUTHORITY_ONLY/AUTHORITY_CONFIRMED/session/connection/1/30",
        "AUTHORITY_ONLY/CONTROL_READY/session/connection/1/50"), events);
  }

  private static ConnectionAuthority connection(String session, String connection, long epoch) {
    return new ConnectionAuthority(session, connection, "token", epoch, epoch,
        ConnectionAuthority.Role.CONTROLLER, true);
  }
}
