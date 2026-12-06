package com.limelight.streamkit;

import java.net.InetAddress;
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
