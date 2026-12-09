package com.limelight.streamkit;

import static org.junit.Assert.*;

import android.view.MotionEvent;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import org.junit.Test;

public class ManagedInputTest {
  @Test
  public void textMatchesWebUtf8PacketAndKeepsCodePointsIntact() throws Exception {
    List<byte[]> packets = new ArrayList<>();
    var input = new ManagedInput(packets::add);
    input.sendText("你A");
    assertArrayEquals(HexFormat.of().parseHex("06020c000000000817000000e4bda041"), packets.get(0));
    packets.clear();
    String text = "a".repeat(29) + "😀你好";
    input.sendText(text);
    StringBuilder reconstructed = new StringBuilder();
    for (byte[] packet : packets) {
      assertTrue(packet.length <= 42);
      java.nio.ByteBuffer payload = java.nio.ByteBuffer.wrap(packet, 12, packet.length - 12);
      reconstructed.append(java.nio.charset.StandardCharsets.UTF_8.newDecoder().decode(payload));
    }
    assertEquals(text, reconstructed.toString());
    assertEquals(2, packets.size());
  }
  @Test
  public void touchMatchesSunshinePacketAndRejectsNonFiniteCoordinates() {
    List<byte[]> packets = new ArrayList<>();
    var input = new ManagedInput(packets::add);
    input.sendTouch(1, 7, .25f, .75f, 1);
    assertArrayEquals(
        HexFormat.of().parseHex(
            "06022400000000200200005501000000070000000000803e0000403f0000803f0000000000000000"),
        packets.get(0));
    input.sendTouch(1, 1, Float.NaN, 0, 1);
    input.sendTouch(1, 1, 0, 0, Float.POSITIVE_INFINITY);
    assertEquals(1, packets.size());
  }
  @Test
  public void canceledPointerIsSentAsNativeCancelWhileOtherPointerKeepsItsId() {
    List<byte[]> packets = new ArrayList<>();
    var input = new ManagedInput(packets::add);
    input.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 19, .25f, .75f, 1);
    input.sendNativeTouch(MotionEvent.ACTION_POINTER_DOWN, 0, 71, .5f, .5f, 1);
    input.sendNativeTouch(MotionEvent.ACTION_POINTER_UP, MotionEvent.FLAG_CANCELED, 71,
        Float.NaN, Float.NaN, Float.NaN);
    input.sendNativeTouch(MotionEvent.ACTION_MOVE, 0, 19, .3f, .7f, 1);
    input.sendNativeTouch(MotionEvent.ACTION_UP, 0, 19, .3f, .7f, 0);
    assertEquals(5, packets.size());
    assertNativeTouch(packets.get(0), 1, 19);
    assertNativeTouch(packets.get(1), 1, 71);
    assertNativeTouch(packets.get(2), 4, 71);
    assertNativeTouch(packets.get(3), 3, 19);
    assertNativeTouch(packets.get(4), 2, 19);
  }
  @Test
  public void ordinaryPointerUpFinalCancellationAndGestureCancellationAreDistinct() {
    List<byte[]> packets = new ArrayList<>();
    var input = new ManagedInput(packets::add);
    input.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 19, .3f, .7f, 1);
    input.sendNativeTouch(MotionEvent.ACTION_POINTER_DOWN, 0, 71, .25f, .75f, 1);
    packets.clear();
    input.sendNativeTouch(MotionEvent.ACTION_POINTER_UP, 0, 71, .25f, .75f, 0);
    input.sendNativeTouch(MotionEvent.ACTION_UP, MotionEvent.FLAG_CANCELED, 19, .3f, .7f, 0);
    input.sendNativeTouch(MotionEvent.ACTION_CANCEL, 0, 99, .9f, .9f, 0);
    assertEquals(3, packets.size());
    assertNativeTouch(packets.get(0), 2, 71);
    assertNativeTouch(packets.get(1), 4, 19);
    assertNativeTouch(packets.get(2), 7, 0);
    assertFalse(ManagedInput.isCanceledRelease(MotionEvent.ACTION_UP, 0));
    assertFalse(ManagedInput.isCanceledRelease(MotionEvent.ACTION_MOVE, MotionEvent.FLAG_CANCELED));
    assertTrue(ManagedInput.isCanceledRelease(MotionEvent.ACTION_UP, MotionEvent.FLAG_CANCELED));
  }

  @Test
  public void cancelledControlGenerationCannotResumeAnOldContact() {
    List<byte[]> packets = new ArrayList<>();
    var input = new ManagedInput(packets::add);
    input.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 19, .3f, .7f, 1);
    input.forgetNativeTouches();
    input.sendNativeTouch(MotionEvent.ACTION_MOVE, 0, 19, .3f, .7f, 1);
    input.sendNativeTouch(MotionEvent.ACTION_UP, 0, 19, .3f, .7f, 0);
    assertEquals(1, packets.size());
    input.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 19, .3f, .7f, 1);
    input.sendNativeTouch(MotionEvent.ACTION_UP, 0, 19, .3f, .7f, 0);
    assertEquals(3, packets.size());
    assertNativeTouch(packets.get(1), 1, 19);
    assertNativeTouch(packets.get(2), 2, 19);
  }

  @Test
  public void recoveredPeerCancelsTouchesAndReleasesKeysBeforeAcceptingNewIntent() {
    List<byte[]> packets = new ArrayList<>();
    boolean[] refuseCompactKeys = {true};
    var channel = new ManagedInput.ControlDelivery(packet -> {
      if (packet.length == 38 && packet[0] == 1 && refuseCompactKeys[0]) return false;
      return packets.add(packet);
    });
    byte[] intent = {0x42};
    assertTrue(channel.synchronize(true));
    assertTrue(channel.send(intent));
    assertFalse(channel.synchronize(false));
    assertTrue(channel.awaitingRelease());
    assertFalse(channel.send(intent));
    assertEquals(1, packets.size());
    assertFalse(channel.synchronize(true));
    assertFalse(channel.send(intent));
    assertNativeTouch(packets.get(1), 7, 0);
    refuseCompactKeys[0] = false;
    assertTrue(channel.synchronize(true));
    assertFalse(channel.awaitingRelease());
    assertTrue(channel.send(intent));
    assertNativeTouch(packets.get(2), 7, 0);
    ByteBuffer keysUp = ByteBuffer.wrap(packets.get(3)).order(ByteOrder.LITTLE_ENDIAN);
    assertEquals(0x7001, Short.toUnsignedInt(keysUp.getShort()));
    assertEquals(34, keysUp.getShort());
    assertEquals(1, keysUp.order(ByteOrder.BIG_ENDIAN).getShort());
    assertArrayEquals(new byte[32], java.util.Arrays.copyOfRange(packets.get(3), 6, 38));
    assertSame(intent, packets.get(4));
  }

  @Test
  public void rotatedControlEpochFencesHeldInputOnTheExistingPeer() {
    List<byte[]> packets = new ArrayList<>();
    var channel = new ManagedInput.ControlDelivery(packets::add);
    byte[] freshIntent = {0x42};
    assertTrue(channel.synchronize(true));
    assertTrue(channel.resetForAuthorityChange());
    assertTrue(channel.awaitingLocalReset());
    assertFalse(channel.synchronize(true));
    assertFalse(channel.send(freshIntent));
    assertTrue(packets.isEmpty());
    channel.localInputReset();
    assertTrue(channel.synchronize(true));
    assertTrue(channel.send(freshIntent));
    assertEquals(3, packets.size());
    assertNativeTouch(packets.get(0), 7, 0);
    assertEquals(38, packets.get(1).length);
    assertSame(freshIntent, packets.get(2));
  }

  @Test
  public void refusedNativeReleaseCancelsTheHoldBeforeAcceptingANewGesture() {
    List<byte[]> packets = new ArrayList<>();
    boolean[] readyToQueue = {true};
    var channel = new ManagedInput.ControlDelivery(packet -> readyToQueue[0] && packets.add(packet));
    var pointer = new ManagedInput(channel::send);
    assertTrue(channel.synchronize(true));
    pointer.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 19, .3f, .7f, 1);
    pointer.sendNativeTouch(MotionEvent.ACTION_MOVE, 0, 19, .3f, .7f, 1);

    // The reliable channel still has the old DOWN and MOVE ahead of its recovery fence.
    readyToQueue[0] = false;
    pointer.sendNativeTouch(MotionEvent.ACTION_UP, 0, 19, .3f, .7f, 0);
    assertFalse(channel.ready());
    assertTrue(channel.awaitingRelease());
    assertTrue(channel.awaitingLocalReset());

    readyToQueue[0] = true;
    assertFalse(channel.synchronize(true));
    pointer.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 20, .3f, .7f, 1);
    assertEquals(2, packets.size());

    pointer.forgetNativeTouches();
    channel.localInputReset();
    assertFalse(channel.synchronize(false));
    assertEquals(2, packets.size());
    assertTrue(channel.synchronize(true));
    assertFalse(channel.awaitingRelease());
    pointer.sendNativeTouch(MotionEvent.ACTION_UP, 0, 19, .3f, .7f, 0);
    pointer.sendNativeTouch(MotionEvent.ACTION_UP, 0, 20, .3f, .7f, 0);
    pointer.sendNativeTouch(MotionEvent.ACTION_DOWN, 0, 21, .3f, .7f, 1);
    pointer.sendNativeTouch(MotionEvent.ACTION_UP, 0, 21, .3f, .7f, 0);

    assertEquals(6, packets.size());
    assertNativeTouch(packets.get(0), 1, 19);
    assertNativeTouch(packets.get(1), 3, 19);
    assertNativeTouch(packets.get(2), 7, 0);
    assertEquals(38, packets.get(3).length);
    assertNativeTouch(packets.get(4), 1, 21);
    assertNativeTouch(packets.get(5), 2, 21);
  }

  private static void assertNativeTouch(byte[] packet, int phase, int pointer) {
    ByteBuffer payload = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN);
    assertEquals(0x55000002, payload.getInt(8));
    assertEquals(phase, Byte.toUnsignedInt(payload.get(12)));
    assertEquals(pointer, payload.getInt(16));
    if (phase == 4 || phase == 7) {
      assertEquals(0f, payload.getFloat(20), 0f);
      assertEquals(0f, payload.getFloat(24), 0f);
      assertEquals(0f, payload.getFloat(28), 0f);
    }
  }
  @Test
  public void matchesGatewayMixedEndianWireFormat() {
    List<byte[]> packets = new ArrayList<>();
    var pointer = new ManagedInput(packets::add);
    pointer.sendMouseMove((short) -2, (short) 3);
    pointer.sendMousePosition((short) 100, (short) 200, (short) 1920, (short) 1080);
    pointer.sendMouseButtonDown((byte) 1);
    pointer.sendMouseButtonUp((byte) 1);
    pointer.sendMouseHighResScroll((short) -120);
    pointer.sendKey((short) 0x8041, true, (byte) 3, (byte) 1);
    pointer.sendKey((short) 0x8041, false, (byte) 0, (byte) 1);
    String[] expected = {"06020c000000000807000000fffe0003",
        "060212000000000e05000000006400c8000007800438", "06020900000000050800000001",
        "06020900000000050900000001", "06020e000000000a0a000000ff88ff880000",
        "06020e000000000a03000000014100030000", "06020e000000000a04000000014100000000"};
    for (int i = 0; i < expected.length; i++)
      assertArrayEquals(HexFormat.of().parseHex(expected[i]), packets.get(i));
  }
  @Test
  public void normalizesOfficialKeyPrefixAndRejectsInvalidKeys() {
    List<byte[]> packets = new ArrayList<>();
    var input = new ManagedInput(packets::add);
    input.sendKey((short) 0x8041, true, (byte) 0, (byte) 0);
    input.sendKey((short) 0x0041, true, (byte) 0, (byte) 0);
    assertArrayEquals(packets.get(0), packets.get(1));
    for (int invalid : new int[] {0, 0x8000, 0x0100, 0x8141, 0xffff}) {
      input.sendKey((short) invalid, true, (byte) 0, (byte) 0);
    }
    assertEquals(2, packets.size());
  }
  @Test
  public void relativeAsAbsoluteAccumulatesAndClamps() {
    List<byte[]> packets = new ArrayList<>();
    var pointer = new ManagedInput(packets::add);
    pointer.sendMouseMoveAsMousePosition((short) 10, (short) -20, (short) 100, (short) 80);
    pointer.sendMouseMoveAsMousePosition((short) 1000, (short) -1000, (short) 100, (short) 80);
    assertArrayEquals(
        HexFormat.of().parseHex("060212000000000e05000000003c0014000000640050"), packets.get(0));
    assertArrayEquals(
        HexFormat.of().parseHex("060212000000000e0500000000640000000000640050"), packets.get(1));
  }
}
