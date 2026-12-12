package com.limelight.streamkit;

import java.io.IOException;
import java.net.InetAddress;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.net.Inet4Address;
import java.util.Collections;
import java.util.List;
import okhttp3.Dns;
import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class ManagedLanDnsTest {
    @Test
    public void discoveryCacheIsBoundToNetworkAddressAndExpiry() throws Exception {
        AtomicLong now = new AtomicLong();
        ManagedLanDns.DiscoveryCache<String> cache = new ManagedLanDns.DiscoveryCache<>(now::get);
        InetAddress first = InetAddress.getByName("192.168.10.42");
        InetAddress second = InetAddress.getByName("192.168.10.43");
        List<InetAddress> old = List.of(first), fresh = List.of(second);
        assertEquals(old, cache.lookup("wifi", first, () -> old));
        assertEquals(old, cache.lookup("wifi", first, () -> fresh));
        assertEquals(fresh, cache.lookup("wifi", second, () -> fresh));
        assertEquals(old, cache.lookup("ethernet", second, () -> old));
        now.set(5000);
        assertEquals(fresh, cache.lookup("ethernet", second, () -> fresh));
    }

    @Test
    public void anotherNetworkDoesNotWaitForOrConsumeAnOldLookup() throws Exception {
        ManagedLanDns.DiscoveryCache<String> cache = new ManagedLanDns.DiscoveryCache<>(() -> 0);
        InetAddress link = InetAddress.getByName("192.168.10.42");
        List<InetAddress> fresh = List.of(InetAddress.getByName("192.168.10.43"));
        CountDownLatch started = new CountDownLatch(1), release = new CountDownLatch(1);
        FutureTask<List<InetAddress>> old = new FutureTask<>(() -> cache.lookup("old", link, () -> {
            started.countDown();
            try {
                if (!release.await(5, TimeUnit.SECONDS)) throw new IOException("Timeout");
            } catch (InterruptedException error) {
                throw new IOException(error);
            }
            return Collections.emptyList();
        }));
        new Thread(old).start();
        try {
            assertTrue(started.await(2, TimeUnit.SECONDS));
            assertEquals(fresh, cache.lookup("new", link, () -> fresh));
        } finally {
            release.countDown();
        }
        assertTrue(old.get(2, TimeUnit.SECONDS).isEmpty());
        assertEquals(fresh, cache.lookup("new", link, Collections::emptyList));
    }

    @Test
    public void discoveryInterfaceHasALocalNameAndTracksTheActualLinkAddress() throws Exception {
        for (String ip : new String[] {"192.168.10.42", "10.20.30.40"}) {
            Inet4Address link = (Inet4Address) InetAddress.getByName(ip);
            InetAddress named = ManagedLanDns.discoveryInterfaceAddress(link);
            assertEquals(link, named);
            assertEquals("streamkit-" + ip.replace('.', '-'), named.getHostName());
        }
    }

    @Test
    public void discoveryIsLimitedToTheOriginalLocalAuthority() {
        assertTrue(ManagedLanDns.allowsDiscovery("RENDER.local.", "render.local"));
        assertFalse(ManagedLanDns.allowsDiscovery("gateway.local", "render.local"));
        assertFalse(ManagedLanDns.allowsDiscovery("render.local.example", "render.local.example"));
        assertFalse(ManagedLanDns.allowsDiscovery("192.168.0.8", "192.168.0.8"));
        assertFalse(ManagedLanDns.allowsDiscovery("render.local", null));
    }

    @Test
    public void fixedLocalAuthorityPrefersCurrentAdvertisementOverAResolvedOldAddress() throws Exception {
        List<InetAddress> current = Dns.SYSTEM.lookup("192.168.10.42");
        List<InetAddress> previous = Dns.SYSTEM.lookup("192.168.10.41");
        assertEquals(current, ManagedLanDns.resolve("render.local", "render.local",
                () -> current, hostname -> previous));
        assertEquals(previous, ManagedLanDns.resolve("render.local", "render.local",
                Collections::emptyList, hostname -> previous));
        assertEquals(previous, ManagedLanDns.resolve("gateway.local", "render.local",
                () -> current, hostname -> previous));
    }
}
