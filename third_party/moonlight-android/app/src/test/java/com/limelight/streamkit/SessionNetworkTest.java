package com.limelight.streamkit;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.Test;

public final class SessionNetworkTest {
  private final List<Long> events = new ArrayList<>();
  private final SessionNetwork.State<String> state =
      new SessionNetwork.State<>((available, at) -> events.add(available ? at : -at));
  private final Set<String> link = new HashSet<>(Arrays.asList("address", "route"));

  @Test public void handoverIgnoresOldLossAndPropertiesAndWaitsForNewLink() {
    state.select("wifi");
    state.properties("wifi", link, 1);
    state.select("ethernet");
    state.lost("wifi", 2);
    state.properties("wifi", null, 3);
    assertTrue(events.isEmpty());
    state.properties("ethernet", link, 4);
    state.properties("ethernet", new HashSet<>(Arrays.asList("route", "address")), 5);
    state.lost("wifi", 6);
    assertEquals(Arrays.asList(4L), events);
  }

  @Test public void linkChangesWakeOnceAndLateAddressesCannotResurrectLostNetwork() {
    state.select("wifi");
    state.properties("wifi", link, 1);
    state.properties("wifi", new HashSet<>(Arrays.asList("address", "newRoute")), 2);
    state.properties("wifi", new HashSet<>(Arrays.asList("newAddress", "newRoute")), 3);
    state.properties("wifi", null, 4);
    state.lost("wifi", 5);
    state.properties("wifi", link, 6);
    state.select("wifi");
    state.properties("wifi", link, 7);
    state.lost("wifi", 8);
    assertEquals(Arrays.asList(2L, 3L, -4L, 7L, -8L), events);
  }

  @Test public void startupWithoutIpSignalsLossUntilLinkBecomesUsable() {
    state.properties(null, null, 1);
    state.select("wifi");
    state.properties("wifi", null, 2);
    state.properties("wifi", link, 3);
    assertEquals(Arrays.asList(-1L, 3L), events);
  }
}
