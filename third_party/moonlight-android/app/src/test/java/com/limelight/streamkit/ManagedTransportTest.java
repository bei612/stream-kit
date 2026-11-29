package com.limelight.streamkit;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

public final class ManagedTransportTest {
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
                    socket.setSoTimeout(2000);
                    BufferedReader headers = new BufferedReader(new InputStreamReader(
                            socket.getInputStream(), StandardCharsets.US_ASCII));
                    assertEquals("POST /api/v1/watch/open HTTP/1.1", headers.readLine());
                    String line;
                    do { line = headers.readLine(); } while (line != null && !line.isEmpty());
                    requests.incrementAndGet();
                    socket.getOutputStream().write(reply);
                }
            }
        } catch (IOException e) {
            if (!server.isClosed()) throw new CompletionException(e);
        }
    }
}
