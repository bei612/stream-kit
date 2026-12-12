package com.limelight.streamkit;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public final class ManagedTransportTest {
    @Test
    public void transientHeartbeatFailureUsesOnlyTheRemainingAuthorityWindow() {
        assertTrue(ManagedSession.retryHeartbeat(new ManagedApi.Failure(0, "TRANSPORT_UNAVAILABLE"), 5000));
        assertTrue(ManagedSession.retryHeartbeat(new ManagedApi.Failure(503, "UNAVAILABLE"), 8000));
        assertFalse(ManagedSession.retryHeartbeat(new ManagedApi.Failure(503, "UNAVAILABLE"), 11000));
        assertFalse(ManagedSession.retryHeartbeat(new ManagedApi.Failure(401, "UNAUTHORIZED"), 100));
        assertFalse(ManagedSession.retryHeartbeat(new ManagedApi.Failure(410, "CONNECTION_LEASE_EXPIRED"), 100));
        assertFalse(ManagedSession.retryHeartbeat(new ManagedApi.Failure(502, "INVALID_PROTOCOL_RESPONSE"), 100));
    }

    @Test
    public void coldStartCanRetryWhenDnsFailedBeforeTransmission() throws Exception {
        WatchLink link = WatchLink.parse("http://transport-fixture.local:8400/watch#key=" + "A".repeat(43), true);
        ManagedApi api = new ManagedApi(link, true, host -> { throw new UnknownHostException(host); });
        try {
            api.open(link);
            fail("Expected DNS failure before the watch request was sent");
        } catch (ManagedApi.Failure failure) {
            assertEquals("STARTUP_ROUTE_UNAVAILABLE", failure.code);
            assertTrue(ManagedSession.retryOpen(failure));
            assertFalse(failure.getMessage().contains("transport-fixture"));
        }
    }

    @Test
    public void coldStartDoesNotRetryWhenTheServerReadThePostAndDroppedTheResponse() throws Exception {
        InetAddress address = InetAddress.getLoopbackAddress();
        try (ServerSocket server = new ServerSocket()) {
            server.bind(new InetSocketAddress(address, 0));
            CompletableFuture<Void> requestRead = CompletableFuture.runAsync(() -> {
                try (Socket socket = server.accept()) {
                    readOpenRequest(socket);
                } catch (IOException error) {
                    throw new CompletionException(error);
                }
            });
            WatchLink link = WatchLink.parse("http://transport-fixture.local:" + server.getLocalPort()
                    + "/watch#key=" + "A".repeat(43), true);
            ManagedApi api = new ManagedApi(link, true, host -> List.of(address));
            try {
                api.open(link);
                fail("Expected the response to be dropped after transmission");
            } catch (ManagedApi.Failure failure) {
                assertEquals("TRANSPORT_UNAVAILABLE", failure.code);
                assertFalse(ManagedSession.retryOpen(failure));
            }
            requestRead.get(2, TimeUnit.SECONDS);
        }
    }

    @Test
    public void admissionCanUseTheNextAddressWithoutReplayingThePost() throws Exception {
        InetAddress unavailableAddress = InetAddress.getByName("127.0.0.2");
        InetAddress listeningAddress = InetAddress.getByName("127.0.0.1");
        AtomicInteger requests = new AtomicInteger();
        CompletableFuture<Void> listening;
        try (ServerSocket server = new ServerSocket()) {
            server.bind(new InetSocketAddress(listeningAddress, 0));
            listening = CompletableFuture.runAsync(() -> respondUnavailable(server, requests));
            String origin = "http://transport-fixture.local:" + server.getLocalPort();
            WatchLink link = WatchLink.parse(origin + "/watch#key=" + "A".repeat(43), true);
            ManagedApi api = new ManagedApi(link, true, name -> List.of(unavailableAddress, listeningAddress));
            try {
                api.open(link);
                fail("Expected the reachable server's HTTP 503");
            } catch (ManagedApi.Failure failure) {
                assertEquals(503, failure.status);
            }
            assertEquals("One API call must reach the server only once", 1, requests.get());
        }
        listening.get(2, TimeUnit.SECONDS);
    }

    private static void respondUnavailable(ServerSocket server, AtomicInteger requests) {
        byte[] reply = ("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\n" +
                "Content-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
        try {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    readOpenRequest(socket);
                    requests.incrementAndGet();
                    socket.getOutputStream().write(reply);
                }
            }
        } catch (IOException e) {
            if (!server.isClosed()) throw new CompletionException(e);
        }
    }

    private static void readOpenRequest(Socket socket) throws IOException {
        socket.setSoTimeout(2000);
        BufferedReader headers = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
        assertEquals("POST /api/v1/watch/open HTTP/1.1", headers.readLine());
        String line;
        do { line = headers.readLine(); } while (line != null && !line.isEmpty());
    }
}
