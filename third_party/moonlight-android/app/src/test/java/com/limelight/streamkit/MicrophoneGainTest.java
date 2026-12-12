package com.limelight.streamkit;

import static org.junit.Assert.*;

import android.media.AudioFormat;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import org.junit.Test;

public class MicrophoneGainTest {
  @Test
  public void zeroIsTransparentAndSavingGainUpdatesTheNextBuffer() {
    MicrophoneGain gain = new MicrophoneGain();
    ByteBuffer pcm = samples(1000, -1000, 147);
    pcm.position(2);
    pcm.order(ByteOrder.BIG_ENDIAN);
    assertEquals(73L, gain.process(pcm, AudioFormat.ENCODING_PCM_16BIT, 1, 48000, 4, 73));
    assertEquals(2, pcm.position());
    assertEquals(ByteOrder.BIG_ENDIAN, pcm.order());
    assertEquals(1000, pcm.order(ByteOrder.LITTLE_ENDIAN).getShort(0));

    gain.setDb(6);
    gain.process(pcm, AudioFormat.ENCODING_PCM_16BIT, 1, 48000, 4, 73);
    assertEquals(1995, pcm.getShort(0));
    assertEquals(-1995, pcm.getShort(2));
    assertEquals(147, pcm.getShort(4));
  }

  @Test
  public void maximumBoostRespectsPeakLimitAndSilence() {
    MicrophoneGain gain = new MicrophoneGain();
    gain.setDb(25);
    ByteBuffer soft = samples(100, 0);
    gain.process(soft, AudioFormat.ENCODING_PCM_16BIT, 1, 48000, 4, 91);
    assertEquals(1778, soft.getShort(0));
    assertEquals(0, soft.getShort(2));

    ByteBuffer loud = samples(-32768, 16000, 0);
    gain.process(loud, AudioFormat.ENCODING_PCM_16BIT, 1, 48000, 6, 91);
    assertEquals(-30000, loud.getShort(0));
    assertTrue(loud.getShort(2) > 0);
    assertEquals(0, loud.getShort(4));
  }

  private static ByteBuffer samples(int... values) {
    ByteBuffer buffer = ByteBuffer.allocateDirect(values.length * Short.BYTES)
                            .order(ByteOrder.LITTLE_ENDIAN);
    for (int i = 0; i < values.length; i++)
      buffer.putShort(i * Short.BYTES, (short) values[i]);
    return buffer;
  }
}
