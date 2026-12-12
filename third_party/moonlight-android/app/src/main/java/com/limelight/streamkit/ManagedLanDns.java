package com.limelight.streamkit;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.FutureTask;
import java.util.concurrent.RejectedExecutionException;
import javax.jmdns.JmDNS;
import javax.jmdns.ServiceInfo;
import javax.jmdns.ServiceEvent;
import javax.jmdns.ServiceListener;
import okhttp3.Dns;

/** Resolves the configured LAN authority through Sunshine's existing DNS-SD advertisement. */
final class ManagedLanDns implements Dns {
    private static final String SERVICE_TYPE = "_nvstream._tcp.local.";
    private static final long DISCOVERY_MS = 3000;
    private static final long CACHE_MS = 5000;
    private static final int MAX_ADDRESSES = 8;

    private final ConnectivityManager connectivity;
    private final WifiManager wifi;
    private final String watchHostname;
    private final Executor cleanup;
    private final DiscoveryCache<Network> cache = new DiscoveryCache<>(SystemClock::elapsedRealtime);

    ManagedLanDns(Context context, String watchHostname, Executor cleanup) {
        this((ConnectivityManager) context.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE),
                (WifiManager) context.getApplicationContext().getSystemService(Context.WIFI_SERVICE), watchHostname, cleanup);
    }

    private ManagedLanDns(ConnectivityManager connectivity, WifiManager wifi, String watchHostname, Executor cleanup) {
        this.cleanup = cleanup;
        this.connectivity = connectivity;
        this.wifi = wifi;
        this.watchHostname = watchHostname;
    }

    ManagedLanDns newNetwork() {
        // Even a route-only change with the same network handle and address
        // must not consume a pending result from the previous link.
        return new ManagedLanDns(connectivity, wifi, watchHostname, cleanup);
    }

    static boolean allowsDiscovery(String requestedName, String watchHostname) {
        String name = canonicalName(requestedName);
        return name.endsWith(".local") && name.equals(canonicalName(watchHostname));
    }

    private static String canonicalName(String name) {
        if (name == null) return "";
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.endsWith(".") ? lower.substring(0, lower.length() - 1) : lower;
    }

    static InetAddress discoveryInterfaceAddress(Inet4Address address) throws UnknownHostException {
        // JmDNS asks the supplied address for its host name even with an explicit
        // instance name. A WLAN without reverse DNS must still reach discovery.
        String label = "streamkit-" + address.getHostAddress().replace('.', '-');
        return InetAddress.getByAddress(label, address.getAddress());
    }

    static List<InetAddress> serviceAddresses(String hostname, ServiceInfo[] services) {
        String wanted = canonicalName(hostname);
        Set<InetAddress> addresses = new LinkedHashSet<>();
        for (ServiceInfo service : services) {
            // The friendly service instance name can differ from the DNS hostname.
            if (!wanted.equals(canonicalName(service.getServer()))) continue;
            for (Inet4Address address : service.getInet4Addresses()) {
                if (!address.isSiteLocalAddress()) continue;
                addresses.add(address);
                if (addresses.size() >= MAX_ADDRESSES) return new ArrayList<>(addresses);
            }
        }
        return new ArrayList<>(addresses);
    }

    @Override
    public List<InetAddress> lookup(String hostname) throws UnknownHostException {
        return resolve(hostname, watchHostname, this::discover, Dns.SYSTEM);
    }

    @FunctionalInterface
    interface LocalDiscovery {
        List<InetAddress> lookup() throws IOException;
    }

    static List<InetAddress> resolve(String hostname, String watchHostname,
                                     LocalDiscovery discovery, Dns system) throws UnknownHostException {
        if (!allowsDiscovery(hostname, watchHostname)) return system.lookup(hostname);

        // The fixed .local authority belongs to the current link. A successful
        // system lookup can still hold the previous address after a server move.
        Exception discoveryFailure = null;
        try {
            List<InetAddress> addresses = discovery.lookup();
            if (!addresses.isEmpty()) return addresses;
        } catch (IOException | SecurityException error) {
            discoveryFailure = error;
        }
        try {
            return system.lookup(hostname);
        } catch (UnknownHostException failure) {
            if (discoveryFailure != null && discoveryFailure != failure)
                failure.addSuppressed(discoveryFailure);
            throw failure;
        }
    }

    // Session-local, single hostname. Never hold the cache lock across mDNS
    // discovery or close, so a different link can start immediately.
    static final class DiscoveryCache<N> {
        interface Clock { long now(); }

        private final Clock clock;
        private N network;
        private InetAddress address;
        private Lookup result;

        DiscoveryCache(Clock clock) {
            this.clock = clock;
        }

        private final class Lookup {
            final FutureTask<List<InetAddress>> task;
            volatile long expiresAt;

            Lookup(LocalDiscovery discovery) {
                task = new FutureTask<>(() -> {
                    List<InetAddress> found = Collections.unmodifiableList(discovery.lookup());
                    expiresAt = clock.now() + CACHE_MS;
                    return found;
                });
            }
        }

        List<InetAddress> lookup(N current, InetAddress local, LocalDiscovery discovery) throws IOException {
            FutureTask<List<InetAddress>> task;
            synchronized (this) {
                if (result == null || !current.equals(network) || !local.equals(address)
                        || (result.task.isDone() && clock.now() >= result.expiresAt)) {
                    network = current;
                    address = local;
                    result = new Lookup(discovery);
                }
                task = result.task;
            }
            task.run();
            try {
                return task.get();
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new IOException("LAN discovery interrupted", error);
            } catch (ExecutionException error) {
                Throwable cause = error.getCause();
                if (cause instanceof IOException) throw (IOException) cause;
                if (cause instanceof RuntimeException) throw (RuntimeException) cause;
                if (cause instanceof Error) throw (Error) cause;
                throw new IOException(cause);
            }
        }
    }

    private List<InetAddress> discover() throws IOException {
        if (connectivity == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M)
            return Collections.emptyList();
        Network network = connectivity.getActiveNetwork();
        if (network == null) return Collections.emptyList();
        NetworkCapabilities caps = connectivity.getNetworkCapabilities(network);
        LinkProperties link = connectivity.getLinkProperties(network);
        if (caps == null || link == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
            return Collections.emptyList();
        boolean onWifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
        if (!onWifi && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
            return Collections.emptyList();
        Inet4Address local = null;
        for (LinkAddress entry : link.getLinkAddresses()) {
            InetAddress address = entry.getAddress();
            if (address instanceof Inet4Address && address.isSiteLocalAddress()) {
                local = (Inet4Address) address;
                break;
            }
        }
        if (local == null) return Collections.emptyList();
        Inet4Address address = local;
        return cache.lookup(network, address, () -> query(network, address, onWifi));
    }

    private List<InetAddress> query(Network network, Inet4Address local, boolean onWifi) throws IOException {
        InetAddress namedInterface = discoveryInterfaceAddress(local);
        WifiManager.MulticastLock lock = onWifi && wifi != null ?
                wifi.createMulticastLock("Stream Kit LAN discovery") : null;
        if (lock != null) lock.acquire();
        long started = SystemClock.elapsedRealtime();
        JmDNS dns = null;
        try {
            dns = JmDNS.create(namedInterface, namedInterface.getHostName());
            // JmDNS 3.6.3 waits the entire timeout on its first list(). Its
            // collector already resolves added services for registered listeners.
            ArrayBlockingQueue<List<InetAddress>> match = new ArrayBlockingQueue<>(1);
            ServiceListener listener = new ServiceListener() {
                @Override public void serviceAdded(ServiceEvent event) { serviceResolved(event); }
                @Override public void serviceRemoved(ServiceEvent event) { }
                @Override public void serviceResolved(ServiceEvent event) {
                    ServiceInfo info = event.getInfo();
                    if (info == null || !info.hasData()) return;
                    List<InetAddress> found = serviceAddresses(watchHostname, new ServiceInfo[] {info});
                    if (!found.isEmpty()) match.offer(found);
                }
            };
            dns.addServiceListener(SERVICE_TYPE, listener);
            try {
                List<InetAddress> addresses = match.poll(DISCOVERY_MS, TimeUnit.MILLISECONDS);
                long resolved = SystemClock.elapsedRealtime();
                Log.i("StreamKitSession", "stream_timing stage=MDNS_COMPLETE at_ms=" + resolved
                        + " elapsed_ms=" + (resolved - started) + " matched=" + (addresses != null));
                if (addresses == null || !network.equals(connectivity.getActiveNetwork()))
                    return Collections.emptyList();
                return addresses;
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new IOException("LAN discovery interrupted", error);
            } finally {
                dns.removeServiceListener(SERVICE_TYPE, listener);
            }
        } finally {
            if (lock != null && lock.isHeld()) lock.release();
            if (dns != null) retire(dns);
        }
    }

    // The listener has detached and no longer needs multicast reception. JmDNS
    // waits for goodbye packets during close. Drain that work on the session's
    // existing executor, which uses orderly shutdown after the last HTTP call.
    private void retire(JmDNS dns) {
        Runnable close = () -> {
            long start = SystemClock.elapsedRealtime();
            try {
                dns.close();
            } catch (IOException error) {
                Log.w("StreamKitSession", "LAN discovery close failed", error);
            } finally {
                long now = SystemClock.elapsedRealtime();
                Log.i("StreamKitSession", "stream_timing stage=MDNS_CLOSED at_ms=" + now
                        + " elapsed_ms=" + (now - start));
            }
        };
        try {
            cleanup.execute(close);
        } catch (RejectedExecutionException stopped) {
            close.run();
        }
    }
}
