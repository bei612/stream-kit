package com.limelight.streamkit;

import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.mockwebserver.MockResponse;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import static org.junit.Assert.*;

public class ManagedApiTest {
    @Test public void touchCapabilityBelongsToTheCurrentAnswerSession() {
        String enabled = "a=x-stream-kit-native-touch:1\r\n";
        String disabled = "a=x-stream-kit-native-touch:0\r\n";
        String media = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
        assertTrue(new ManagedApi.Answer("v=0\r\n" + enabled + media, null).nativeTouch);
        for (String attributes : new String[] {"", disabled, enabled + disabled, enabled + enabled,
                "a=x-stream-kit-native-touch:true\r\n", media + enabled})
            assertFalse(new ManagedApi.Answer("v=0\r\n" + attributes, null).nativeTouch);
    }
    private static final String KEY = "A".repeat(43);
    private MockWebServer server;
    private final List<String> requests = new ArrayList<>();
    private String base;
    private boolean redirect;
    private boolean slowStartup;
    private volatile boolean slowAuthority;
    private String mediaLocation = "/api/host/stream/webrtc/42";
    private String joinedHost = "17";
    private String revision = "2";
    private String connectionRole = "viewer";
    private String exhibitionFields = "";
    private String watchGraceField = "";
    private boolean restartSupported;
    private boolean allowRemoteStop;
    private boolean stopPending;

    @Before public void start() throws Exception {
        server = new MockWebServer();
        server.setDispatcher(new Dispatcher() {
            @Override public MockResponse dispatch(RecordedRequest request) { return handle(request); }
        });
        server.start();
        base = "http://127.0.0.1:" + server.getPort();
    }
    @After public void stop() throws IOException { server.shutdown(); }

    private WatchLink link() { return WatchLink.parse(base + "/watch#key=" + KEY, true); }

    private String state() {
        return "{\"session_id\":\"session-1\",\"host_id\":" + joinedHost + ",\"app_id\":29," +
                "\"revision\":" + revision + ",\"control_epoch\":" + (allowRemoteStop ? 3 : 0) + "," +
                watchGraceField +
                (allowRemoteStop ? "\"can_stop_remote\":true," : "") + "\"connection_token\":\"connection-secret\"," +
                "\"connection\":{\"connection_id\":\"connection-1\",\"role\":\"" + connectionRole + "\"" + exhibitionFields + "}," +
                "\"audio\":{\"microphone_enabled\":true}}";
    }

    private MockResponse handle(RecordedRequest exchange) {
        String path = exchange.getPath();
        synchronized (requests) { requests.add(exchange.getMethod() + " " + path); }
        MockResponse result = new MockResponse();
        String response = "{}";
        int code = 200;
        if (path.equals("/api/v1/watch/open")) {
            if (slowStartup) result.setHeadersDelay(13, TimeUnit.SECONDS);
            if (!("Bearer " + KEY).equals(exchange.getHeader("Authorization"))) code = 401;
            if (redirect) { code = 302; result.addHeader("Location", base + "/redirected"); }
            result.addHeader("X-Stream-Port", String.valueOf(server.getPort()));
            response = "{\"invitation\":\"invitation-secret\",\"session_id\":\"session-1\",\"host_id\":17,\"app_id\":29,\"gateway_public_url\":\"\"}";
        } else if (path.equals("/api/v1/client-sessions/join")) {
            if (!"Bearer invitation-secret".equals(exchange.getHeader("Authorization"))) code = 401;
            if (!"{\"client_type\":\"android\",\"supports_startup_preferences\":true}".equals(exchange.getBody().readUtf8()))
                code = 400;
            response = state();
        } else if (path.startsWith("/api/v1/client-sessions/session-1/connections/connection-1")) {
            if (!"Bearer connection-secret".equals(exchange.getHeader("Authorization"))) code = 401;
            if (path.endsWith("/ticket")) response = "{\"ticket\":\"media-secret\",\"expires_at\":\"2026-11-06T12:00:00Z\",\"role\":\"controller\"}";
            else if (path.endsWith("/stop")) {
                if (!"POST".equals(exchange.getMethod()) ||
                        !"{\"expected_epoch\":3}".equals(exchange.getBody().readUtf8())) code = 400;
                if (code == 200 && stopPending) code = 202;
                response = stopPending ? "{\"state\":\"stopping\"}" : "{\"state\":\"stopped\"}";
            }
            else {
                if (slowAuthority && (path.endsWith("/heartbeat") || path.endsWith("/resume"))) {
                    result.setHeadersDelay(6, TimeUnit.SECONDS);
                }
                response = state();
            }
        } else if (path.startsWith("/api/host/stream/")) {
            if (!"media-secret".equals(exchange.getHeader("X-Stream-Media-Ticket")) ||
                    exchange.getHeader("Authorization") != null) code = 401;
            if (exchange.getMethod().equals("POST")) {
                code = code == 200 ? 201 : code;
                result.addHeader("Location", mediaLocation);
                if (restartSupported) result.addHeader("X-Stream-Ice-Restart", "1");
                response = "v=0\r\n";
            } else if (exchange.getMethod().equals("PATCH")) {
                if (!mediaLocation.equals(path) || !"*".equals(exchange.getHeader("If-Match"))
                        || !"1".equals(exchange.getHeader("X-Stream-Ice-Generation"))
                        || !"application/sdp".equals(exchange.getHeader("Content-Type"))
                        || !"v=0\r\n".equals(exchange.getBody().readUtf8())) code = 400;
                result.addHeader("Content-Type", "application/sdp");
                response = "v=0\r\n";
            }
        } else code = 404;
        if (path.startsWith("/api/v1/")) response = "{\"status\":\"ok\",\"data\":" + response + "}";
        return result.setResponseCode(code).setBody(response);
    }

    @Test public void remoteStopUsesTheAuthorizedConnectionAndDistinguishesPendingCleanup() throws Exception {
        allowRemoteStop = true;
        ManagedApi api = new ManagedApi(link(), true);
        ConnectionAuthority viewer = api.open(link()).authority;
        assertFalse(viewer.canStopRemote);
        assertThrows(ManagedApi.Failure.class, () -> api.stopRemote(viewer));
        assertTrue(requests.stream().noneMatch(request -> request.endsWith("/stop")));
        connectionRole = "controller";
        ConnectionAuthority controller = api.heartbeat(viewer, false, false);
        assertTrue(controller.canStopRemote);
        assertTrue(api.stopRemote(controller));
        stopPending = true;
        assertFalse(api.stopRemote(controller));
        assertEquals(2, requests.stream().filter(request -> request.endsWith("/stop")).count());
    }

    @Test public void admissionHeartbeatAndMediaUseSeparateCredentials() throws Exception {
        ManagedApi api = new ManagedApi(link(), true);
        ManagedApi.Admission admission = api.open(link());
        assertEquals(17, admission.hostId);
        assertEquals(29, admission.appId);
        assertEquals(base + "/", admission.gateway.toString());
        assertEquals(ConnectionAuthority.Role.VIEWER, admission.authority.role);
        ManagedApi.Ticket ticket = api.ticket(admission.authority);
        assertEquals(ConnectionAuthority.Role.VIEWER, admission.authority.role);
        assertEquals("connection-1", api.heartbeat(admission.authority, false, false).connectionId);
        assertEquals("session-1", api.resume(admission.authority).sessionId);
        ManagedApi.Answer answer = api.offer(admission, ticket, "v=0\r\n");
        assertEquals(base + mediaLocation, answer.resource.toString());
        api.deleteMedia(admission, ticket, answer.resource);
        api.leave(admission.authority);
        assertEquals(8, requests.size());
        assertTrue(requests.stream().noneMatch(value -> value.contains(KEY) || value.contains("secret")));
    }

    @Test public void networkChangeInterruptsHeartbeatAndFencesQueuedRequestsButAllowsCleanup() throws Exception {
        ManagedApi api = new ManagedApi(link(), true);
        ManagedApi.Admission joined = api.open(link());
        ManagedApi old = api.forOperation();
        ManagedApi.Ticket ticket = old.ticket(joined.authority);
        ManagedApi.Answer answer = old.offer(joined, ticket, "v=0\r\n");

        CountDownLatch received = new CountDownLatch(1), release = new CountDownLatch(1);
        server.setDispatcher(new Dispatcher() {
            @Override public MockResponse dispatch(RecordedRequest request) throws InterruptedException {
                if (request.getPath().endsWith("/heartbeat")) {
                    received.countDown();
                    release.await(5, TimeUnit.SECONDS);
                }
                return handle(request);
            }
        });
        FutureTask<ManagedApi.Failure> pending = new FutureTask<>(() -> assertThrows(ManagedApi.Failure.class,
                () -> old.heartbeat(joined.authority, false, false)));
        new Thread(pending).start();
        try {
            assertTrue(received.await(2, TimeUnit.SECONDS));
            ManagedApi next = api.networkChanged();
            assertEquals("TRANSPORT_UNAVAILABLE", pending.get(2, TimeUnit.SECONDS).code);
            int sent = server.getRequestCount();
            assertThrows(ManagedApi.Failure.class, () -> old.ticket(joined.authority));
            assertThrows(ManagedApi.Failure.class, () -> old.offer(joined, ticket, "v=0\r\n"));
            assertEquals(sent, server.getRequestCount());
            assertEquals(joined.authority.connectionId, next.forOperation().resume(joined.authority).connectionId);
            old.deleteMedia(joined, ticket, answer.resource);
            assertEquals(sent + 2, server.getRequestCount());
        } finally {
            release.countDown();
        }
    }

    @Test public void restartUsesExistingResourceAndRecoveryNeverReplacesAnUnrelatedPeer() throws Exception {
        ManagedApi api = new ManagedApi(link(), true);
        ManagedApi.Admission joined = api.open(link());
        ManagedApi.Ticket fresh = api.ticket(joined.authority);
        String sdp = "v=0\r\n";
        ManagedApi.Answer legacy = api.offer(joined, fresh, sdp);
        assertFalse(legacy.iceRestart);
        assertThrows(ManagedApi.Failure.class, () -> api.restartIce(joined, fresh, legacy, 1, sdp));
        restartSupported = true;
        ManagedApi.Answer media = api.offer(joined, fresh, sdp);
        assertTrue(media.iceRestart);
        assertThrows(ManagedApi.Failure.class, () -> api.restartIce(joined, fresh, media, 0, sdp));
        assertEquals(sdp, api.restartIce(joined, fresh, media, 1, sdp));
        assertThrows(ManagedApi.Failure.class,
                () -> api.offer(joined, fresh, sdp, okhttp3.HttpUrl.get("https://elsewhere.invalid/api/host/stream/webrtc/1")));
        api.deleteMedia(joined, fresh, media.resource, true);
        api.offer(joined, fresh, sdp, media.resource);
        api.deleteMedia(joined, fresh, media.resource);
        assertEquals(9, requests.size());
        for (int i = 0; i < 6; i++) server.takeRequest(1, TimeUnit.SECONDS);
        assertEquals("1", server.takeRequest(1, TimeUnit.SECONDS).getHeader("X-Stream-Recovery"));
        assertEquals("42", server.takeRequest(1, TimeUnit.SECONDS).getHeader("X-Stream-Replaces"));
        assertNull(server.takeRequest(1, TimeUnit.SECONDS).getHeader("X-Stream-Recovery"));
    }

    @Test public void lateSubmittedOfferKeepsItsLocationForCleanup() throws Exception {
        ManagedApi api = new ManagedApi(link(), true);
        ManagedApi.Admission joined = api.open(link());
        ManagedApi old = api.forOperation();
        ManagedApi.Ticket ticket = old.ticket(joined.authority);
        CountDownLatch submitted = new CountDownLatch(1), release = new CountDownLatch(1);
        server.setDispatcher(new Dispatcher() {
            @Override public MockResponse dispatch(RecordedRequest request) throws InterruptedException {
                if ("POST".equals(request.getMethod())) {
                    submitted.countDown();
                    release.await(5, TimeUnit.SECONDS);
                }
                return handle(request);
            }
        });
        FutureTask<ManagedApi.Answer> pending = new FutureTask<>(() -> old.offer(joined, ticket, "v=0\r\n"));
        new Thread(pending).start();
        try {
            assertTrue(submitted.await(2, TimeUnit.SECONDS));
            api.cancelRecovery();
        } finally {
            release.countDown();
        }
        ManagedApi.Answer late = pending.get(2, TimeUnit.SECONDS);
        old.deleteMedia(joined, ticket, late.resource);
        assertTrue(requests.contains("DELETE " + mediaLocation));
    }

    @Test public void heartbeatReportsMicrophoneWithTheCapturedControlEpoch() throws Exception {
        allowRemoteStop = true;
        connectionRole = "controller";
        revision = "7";
        ManagedApi api = new ManagedApi(link(), true);
        ConnectionAuthority current = api.open(link()).authority;
        api.heartbeat(current, true, true);

        assertNotNull(server.takeRequest(1, TimeUnit.SECONDS));
        assertNotNull(server.takeRequest(1, TimeUnit.SECONDS));
        RecordedRequest heartbeat = server.takeRequest(1, TimeUnit.SECONDS);
        assertNotNull(heartbeat);
        assertEquals("POST", heartbeat.getMethod());
        assertTrue(heartbeat.getPath().endsWith("/heartbeat"));
        org.json.JSONObject observation = new org.json.JSONObject(heartbeat.getBody().readUtf8());
        assertEquals(current.controlEpoch, observation.getLong("control_epoch"));
        assertTrue(observation.getBoolean("microphone"));
        assertTrue(observation.getBoolean("microphone_live"));
        assertEquals(3, requests.size());
    }

    @Test public void redirectsCannotForwardAdmissionCredential() throws Exception {
        redirect = true;
        try { new ManagedApi(link(), true).open(link()); fail("Redirect accepted"); }
        catch (ManagedApi.Failure error) { assertEquals(302, error.status); }
        assertEquals(List.of("POST /api/v1/watch/open"), requests);
    }

    @Test public void authorityResumeNegotiatesViewingGraceWithoutReplacingMedia() throws Exception {
        ManagedApi api = new ManagedApi(link(), true);
        ConnectionAuthority legacy = api.open(link()).authority;
        assertEquals(0, legacy.watchGraceMs);
        watchGraceField = "\"watch_grace_ms\":30000,";
        ConnectionAuthority resumed = api.resume(legacy);
        assertEquals(30000, resumed.watchGraceMs);
        assertEquals(legacy.sessionId, resumed.sessionId);
        assertEquals(legacy.connectionId, resumed.connectionId);
        assertTrue(requests.stream().noneMatch(request -> request.contains("/api/host/stream/")));
        watchGraceField = "\"watch_grace_ms\":\"30000\",";
        ManagedApi.Failure invalid = assertThrows(ManagedApi.Failure.class,
                () -> api.heartbeat(resumed, false, false));
        assertEquals("INVALID_PROTOCOL_RESPONSE", invalid.code);
    }

    @Test public void heartbeatKeepsItsShortDeadlineWhileRecoveryAllowsASlowResponse() throws Exception {
        ManagedApi api = new ManagedApi(link(), true);
        ConnectionAuthority original = api.open(link()).authority;
        slowAuthority = true;
        ManagedApi.Failure heartbeat = assertThrows(ManagedApi.Failure.class,
                () -> api.heartbeat(original, false, false));
        assertEquals("TRANSPORT_UNAVAILABLE", heartbeat.code);
        assertTrue("CALL_INTERRUPTED".equals(heartbeat.transportCause) || "SOCKET_TIMEOUT".equals(heartbeat.transportCause));
        ConnectionAuthority resumed = api.resume(original);
        assertEquals(original.sessionId, resumed.sessionId);
        assertEquals(original.connectionId, resumed.connectionId);
        slowAuthority = false;
        assertEquals(original.connectionId, api.heartbeat(original, false, false).connectionId);
        synchronized (requests) {
            assertEquals(2, requests.stream().filter(request -> request.endsWith("/heartbeat")).count());
            assertEquals(1, requests.stream().filter(request -> request.endsWith("/resume")).count());
        }
    }

    @Test public void firstLaunchCanWaitForRendererEnrollment() throws Exception {
        slowStartup = true;
        ManagedApi api = new ManagedApi(link(), true);
        ManagedApi.Admission admission = api.open(link());
        assertEquals(17, admission.hostId);
        api.leave(admission.authority);
        assertEquals(List.of("POST /api/v1/watch/open", "POST /api/v1/client-sessions/join",
                "DELETE /api/v1/client-sessions/session-1/connections/connection-1"), requests);
    }

    @Test public void mismatchedApplicationReleasesJoinedConnection() throws Exception {
        joinedHost = "18";
        try { new ManagedApi(link(), true).open(link()); fail("Wrong app accepted"); }
        catch (ManagedApi.Failure error) { assertEquals(502, error.status); }
        assertTrue(requests.contains("DELETE /api/v1/client-sessions/session-1/connections/connection-1"));
    }

    @Test public void foreignMediaLocationIsRejectedBeforeTicketCanBeSent() throws Exception {
        mediaLocation = "https://untrusted.invalid/api/host/stream/webrtc/42";
        ManagedApi api = new ManagedApi(link(), true);
        ManagedApi.Admission admission = api.open(link());
        try { api.offer(admission, api.ticket(admission.authority), "v=0\r\n"); fail("Foreign media location accepted"); }
        catch (ManagedApi.Failure error) { assertEquals(502, error.status); }
        assertEquals(4, requests.size());
    }

    @Test public void numericStringsCannotBecomeAuthorityVersions() throws Exception {
        revision = "\"2\"";
        try { new ManagedApi(link(), true).open(link()); fail("Coerced authority version"); }
        catch (ManagedApi.Failure error) { assertEquals(502, error.status); }
    }

    @Test public void unknownRolesFailClosed() throws Exception {
        connectionRole = "admin";
        try { new ManagedApi(link(), true).open(link()); fail("Unknown role accepted"); }
        catch (ManagedApi.Failure error) { assertEquals(502, error.status); }
    }

    @Test public void exhibitionPreferencesAreIndependentAndRequireControl() throws Exception {
        connectionRole = "controller";
        exhibitionFields = ",\"exhibition\":true,\"exhibition_startup\":{\"auto_microphone\":false,\"mute_playback\":true}";
        ManagedApi api = new ManagedApi(link(), true);
        ConnectionAuthority authority = api.open(link()).authority;
        assertTrue(authority.exhibition);
        assertFalse(authority.exhibitionAutoMicrophone);
        assertTrue(authority.exhibitionMutePlayback);
        exhibitionFields = ",\"exhibition\":true,\"exhibition_startup\":{\"auto_microphone\":true,\"mute_playback\":false}";
        authority = api.heartbeat(authority, false, false);
        assertTrue(authority.exhibitionAutoMicrophone);
        assertFalse(authority.exhibitionMutePlayback);
        connectionRole = "viewer";
        authority = api.heartbeat(authority, false, false);
        assertFalse(authority.exhibition);
        assertFalse(authority.exhibitionAutoMicrophone);
        assertFalse(authority.exhibitionMutePlayback);
    }

    @Test public void olderServersKeepTheirBundledExhibitionDefaults() throws Exception {
        connectionRole = "controller";
        exhibitionFields = ",\"exhibition\":true";
        ConnectionAuthority authority = new ManagedApi(link(), true).open(link()).authority;
        assertTrue(authority.exhibitionAutoMicrophone);
        assertTrue(authority.exhibitionMutePlayback);
    }
}
