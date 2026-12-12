package com.limelight.streamkit;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import javax.net.ssl.SSLException;

import okhttp3.Call;
import okhttp3.ConnectionPool;
import okhttp3.EventListener;
import okhttp3.HttpUrl;
import okhttp3.Dns;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okio.BufferedSink;

/** Blocking protocol adapter. Its owner runs calls off the UI/authority executor. */
public final class ManagedApi {
    private static final int MAX_BODY = 1024 * 1024;
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final MediaType SDP = MediaType.get("application/sdp");
    private final OkHttpClient http;
    private final OkHttpClient heartbeatHttp;
    private final OkHttpClient resumeHttp;
    private final OkHttpClient startupHttp;
    private final HttpUrl control;
    private final boolean developmentHttp;
    private final boolean traceRequests;
    private final RecoveryCalls recovery;
    private ManagedApi operation;

    public static final class Failure extends IOException {
        public final int status;
        public final String code;
        final String transportCause;
        Failure(int status, String code) {
            this(status, code, null);
        }

        private Failure(int status, String code, String transportCause) {
            super("云端渲染客户端请求失败 (" + status + ", " + code + ")");
            this.status = status;
            this.code = code;
            this.transportCause = transportCause;
        }
    }

    public static final class Admission {
        public final ConnectionAuthority authority;
        public final long hostId;
        public final long appId;
        public final HttpUrl gateway;
        Admission(ConnectionAuthority authority, long hostId, long appId, HttpUrl gateway) {
            this.authority = authority;
            this.hostId = hostId;
            this.appId = appId;
            this.gateway = gateway;
        }
        @Override public String toString() { return "Admission{credentials=[redacted]}"; }
    }

    public static final class Ticket {
        private final String token;
        public final String expiresAt;
        Ticket(String token, String expiresAt) { this.token = token; this.expiresAt = expiresAt; }
        @Override public String toString() { return "Ticket{credentials=[redacted]}"; }
    }

    public static final class Answer {
        public final String sdp;
        public final HttpUrl resource;
        final boolean nativeTouch;
        final boolean iceRestart;
        Answer(String sdp, HttpUrl resource) { this(sdp, resource, false); }
        Answer(String sdp, HttpUrl resource, boolean iceRestart) {
            this.iceRestart = iceRestart;
            this.sdp = sdp;
            this.resource = resource;
            boolean declared = false, invalid = false;
            for (String line : sdp.split("\r?\n")) {
                if (line.startsWith("m=")) break;
                if (!line.startsWith("a=x-stream-kit-native-touch:")) continue;
                if (declared || !line.equals("a=x-stream-kit-native-touch:1")) invalid = true;
                declared = true;
            }
            nativeTouch = declared && !invalid;
        }
        @Override public String toString() { return "Answer{session=[redacted]}"; }
    }

    public ManagedApi(WatchLink link, boolean developmentHttp) {
        this(link, developmentHttp, Dns.SYSTEM);
    }

    ManagedApi(Context context, WatchLink link, boolean developmentHttp, java.util.concurrent.Executor cleanup) {
        this(link, developmentHttp, new ManagedLanDns(context, HttpUrl.get(link.origin()).host(), cleanup), true);
    }

    ManagedApi(WatchLink link, boolean developmentHttp, Dns dns) {
        this(link, developmentHttp, dns, false);
    }

    private ManagedApi(WatchLink link, boolean developmentHttp, Dns dns, boolean identifyDevice) {
        this(HttpUrl.get(link.origin()), developmentHttp, identifyDevice, newClient(dns, identifyDevice), null);
    }

    private static OkHttpClient.Builder newClient(Dns dns, boolean identifyDevice) {
        OkHttpClient.Builder builder = new OkHttpClient.Builder();
        if (identifyDevice) builder.addNetworkInterceptor(new ExhibitionIdentity());
        return builder.dns(dns)
                .connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
                .callTimeout(15, TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false)
                .retryOnConnectionFailure(false);
    }

    private ManagedApi(HttpUrl control, boolean developmentHttp, boolean traceRequests,
                       OkHttpClient.Builder builder, RecoveryCalls recovery) {
        this.control = control;
        this.developmentHttp = developmentHttp;
        this.traceRequests = traceRequests;
        this.recovery = recovery;
        this.http = builder.eventListenerFactory(call -> new RequestEvents(call, traceRequests, recovery)).build();
        // Leave time for another authority request before the 15-second lease expires.
        this.heartbeatHttp = http.newBuilder().callTimeout(5, TimeUnit.SECONDS).build();
        // Recovery may reconnect TCP/TLS. Its deadline stays below the local authority age limit.
        this.resumeHttp = http.newBuilder().callTimeout(10, TimeUnit.SECONDS).build();
        // First launch may enroll the configured renderer (40 seconds), then
        // admit the viewer. Heartbeats retain the short authority deadline.
        this.startupHttp = http.newBuilder().readTimeout(60, TimeUnit.SECONDS)
                .callTimeout(60, TimeUnit.SECONDS).build();
        validateTransport(control);
    }

    // Capture on the session thread before queuing work. Cleanup and remote stop
    // must remain possible even after cancellation of the operation that owned media.
    ManagedApi forOperation() {
        if (operation == null)
            operation = new ManagedApi(control, developmentHttp, traceRequests,
                    http.newBuilder(), new RecoveryCalls());
        return operation;
    }

    void cancelRecovery() {
        if (operation != null) {
            operation.recovery.cancel();
            operation = null;
        }
    }

    ManagedApi networkChanged() {
        cancelRecovery();
        Dns dns = http.dns();
        if (dns instanceof ManagedLanDns) dns = ((ManagedLanDns) dns).newNetwork();
        return new ManagedApi(control, developmentHttp, traceRequests,
                http.newBuilder().dns(dns).connectionPool(new ConnectionPool()), null);
    }

    private static final class RecoveryCalls {
        private final Set<Call> active = new HashSet<>();
        private boolean cancelled;

        synchronized boolean start(Call call) {
            if (cancelled) return false;
            active.add(call);
            return true;
        }

        synchronized void finish(Call call) {
            active.remove(call);
        }

        void cancel() {
            Call[] pending;
            synchronized (this) {
                cancelled = true;
                pending = active.toArray(new Call[0]);
                active.clear();
            }
            for (Call call : pending) call.cancel();
        }
    }

    private static final class RequestEvents extends EventListener {
        private static final AtomicLong sequence = new AtomicLong();
        private final long id;
        private final RecoveryCalls recovery;
        private long startedAt, dnsAt;

        private final String operation;

        RequestEvents(Call call, boolean trace, RecoveryCalls recovery) {
            id = trace ? sequence.incrementAndGet() : 0;
            this.recovery = recovery;
            // Never log a path, credential, hostname or server-supplied identifier.
            Request request = call.request();
            String path = request.url().encodedPath();
            if (path.endsWith("/heartbeat")) operation = "heartbeat";
            else if (path.endsWith("/resume")) operation = "resume";
            else if (path.endsWith("/ticket")) operation = "ticket";
            else if (path.endsWith("/webrtc") && "POST".equals(request.method())) operation = "offer";
            else operation = request.method();
        }

        @Override public void callStart(Call call) {
            if (recovery != null && !"DELETE".equals(call.request().method()) && !recovery.start(call)) {
                call.cancel();
                return;
            }
            if (id != 0) {
                startedAt = SystemClock.elapsedRealtime();
                record("REQUEST_START", startedAt);
            }
        }

        @Override public void dnsStart(Call call, String hostname) {
            if (id != 0) dnsAt = SystemClock.elapsedRealtime();
        }

        @Override public void dnsEnd(Call call, String hostname, List<InetAddress> addresses) {
            record("DNS_COMPLETE", dnsAt);
        }

        @Override public void requestHeadersStart(Call call) {
            // Once an offer is submitted the server may allocate a resource.
            // Read its Location so the owner can delete even a late answer.
            if (recovery != null && "offer".equals(operation)) recovery.finish(call);
        }

        @Override public void requestHeadersEnd(Call call, Request request) {
            if (request.body() == null) record("REQUEST_SENT", startedAt);
        }

        @Override public void requestBodyEnd(Call call, long bytes) {
            record("REQUEST_SENT", startedAt);
        }

        @Override public void responseHeadersEnd(Call call, Response response) {
            if (id != 0 && (response.code() >= 400 || "offer".equals(operation)
                    || "PATCH".equals(operation) || "DELETE".equals(operation))) {
                long now = SystemClock.elapsedRealtime();
                Log.i("StreamKitSession", "stream_timing stage=RESPONSE_HEADERS request_id=" + id
                        + " operation=" + operation + " status=" + response.code()
                        + " at_ms=" + now + " elapsed_ms=" + (now - startedAt));
            }
        }

        @Override public void callEnd(Call call) {
            if (recovery != null) recovery.finish(call);
        }

        @Override public void callFailed(Call call, IOException error) {
            callEnd(call);
            if (startedAt != 0) record("REQUEST_FAILED", startedAt);
        }

        private void record(String stage, long from) {
            if (id == 0) return;
            long now = SystemClock.elapsedRealtime();
            Log.i("StreamKitSession", "stream_timing stage=" + stage + " request_id=" + id
                    + " operation=" + operation + " at_ms=" + now + " elapsed_ms=" + (now - from));
        }
    }

    public Admission open(WatchLink link) throws IOException {
        if (!control.equals(HttpUrl.get(link.origin()))) throw protocol();
        try {
            JSONObject invitation;
            String streamPort;
            try (Response response = execute(startupHttp, controlRequest("/api/v1/watch/open", link.admissionAuthorization())
                    .post(RequestBody.create("", JSON)).build())) {
                streamPort = response.header("X-Stream-Port");
                invitation = data(response);
            }
            long hostId = positiveId(invitation, "host_id");
            long appId = positiveId(invitation, "app_id");
            String publicGateway = invitation.optString("gateway_public_url", "");
            HttpUrl gateway;
            if (!publicGateway.isEmpty()) {
                gateway = HttpUrl.parse(publicGateway);
                if (gateway == null) throw protocol();
                validateTransport(gateway);
                if (!gateway.encodedPath().endsWith("/")) {
                    gateway = gateway.newBuilder().addPathSegment("").build();
                }
            } else {
                if (streamPort == null || !streamPort.matches("[0-9]{1,5}")) throw protocol();
                int port = Integer.parseInt(streamPort);
                if (port < 1 || port > 65535) throw protocol();
                gateway = control.newBuilder().port(port).build();
            }
            String bearer = credential(invitation, "invitation");
            JSONObject joined = controlJson("/api/v1/client-sessions/join", "Bearer " + bearer, "POST", "{\"client_type\":\"android\",\"supports_startup_preferences\":true}");
            ConnectionAuthority authority = authority(joined);
            // A valid late join can always be explicitly released by the caller.
            boolean accepted = false;
            try {
                if (positiveId(joined, "host_id") != hostId || positiveId(joined, "app_id") != appId ||
                        !authority.sessionId.equals(invitation.getString("session_id"))) throw protocol();
                accepted = true;
                return new Admission(authority, hostId, appId, gateway);
            } finally {
                if (!accepted) {
                    try { leave(authority); } catch (IOException ignored) { }
                }
            }
        } catch (JSONException | IllegalArgumentException exception) {
            throw protocol();
        }
    }

    public ConnectionAuthority heartbeat(ConnectionAuthority current, boolean microphone, boolean live) throws IOException {
        String body = "{\"microphone\":" + microphone + ",\"microphone_live\":" + live
                + (current.controlEpoch == 0 ? "" : ",\"control_epoch\":" + current.controlEpoch) + "}";
        return update(heartbeatHttp, current, "/heartbeat", body);
    }

    public ConnectionAuthority resume(ConnectionAuthority current) throws IOException {
        return update(resumeHttp, current, "/resume", "{}");
    }

    private ConnectionAuthority update(OkHttpClient client, ConnectionAuthority current, String operation, String body) throws IOException {
        try (Response response = execute(client,
                controlRequest(connectionPath(current) + operation, current.authorization())
                        .post(RequestBody.create(body, JSON)).build())) {
            ConnectionAuthority next = authority(data(response));
            if (!next.sessionId.equals(current.sessionId) || !next.connectionId.equals(current.connectionId)) throw protocol();
            return next;
        } catch (JSONException | IllegalArgumentException exception) { throw protocol(); }
    }

    public Ticket ticket(ConnectionAuthority current) throws IOException {
        try {
            JSONObject result = controlJson(connectionPath(current) + "/ticket", current.authorization(), "POST", "{}");
            return new Ticket(credential(result, "ticket"), result.getString("expires_at"));
        } catch (JSONException | IllegalArgumentException exception) { throw protocol(); }
    }

    public void leave(ConnectionAuthority current) throws IOException {
        try (Response response = execute(controlRequest(connectionPath(current), current.authorization()).delete().build())) {
            if (response.code() != 410 && response.code() != 404 && !response.isSuccessful()) throw failure(response);
        }
    }

    public boolean stopRemote(ConnectionAuthority current) throws IOException {
        if (!current.canStopRemote) throw new Failure(409, "SESSION_CONFLICT");
        String body = "{\"expected_epoch\":" + current.controlEpoch + "}";
        try (Response response = execute(startupHttp,
                controlRequest(connectionPath(current) + "/stop", current.authorization())
                        .post(RequestBody.create(body, JSON)).build())) {
            String state = data(response).getString("state");
            if ("stopped".equals(state)) return true;
            if ("stopping".equals(state)) return false;
            throw protocol();
        } catch (JSONException exception) {
            throw protocol();
        }
    }

    public String iceConfiguration(Admission admission, Ticket ticket) throws IOException {
        try (Response response = execute(mediaRequest(admission, ticket, mediaEndpoint(admission, "webrtc"))
                .method("OPTIONS", null).build())) {
            if (!response.isSuccessful()) throw failure(response);
            return String.join(",", response.headers("Link"));
        }
    }

    public JSONObject profile(Admission admission, Ticket ticket) throws IOException {
        try (Response response = execute(mediaRequest(admission, ticket, mediaEndpoint(admission, "profile")).get().build())) {
            if (!response.isSuccessful()) throw failure(response);
            return new JSONObject(body(response));
        } catch (JSONException exception) { throw protocol(); }
    }

    public Answer offer(Admission admission, Ticket ticket, String sdp) throws IOException {
        return offer(admission, ticket, sdp, null);
    }

    Answer offer(Admission admission, Ticket ticket, String sdp, HttpUrl previous) throws IOException {
        HttpUrl endpoint = mediaEndpoint(admission, "webrtc");
        Request.Builder request = mediaRequest(admission, ticket, endpoint);
        if (previous != null)
            request.header("X-Stream-Replaces", streamId(admission, previous));
        try (Response response = execute(request.post(RequestBody.create(sdp, SDP)).build())) {
            if (response.code() != 201) throw failure(response);
            String location = response.header("Location");
            HttpUrl resource = location == null ? null : endpoint.resolve(location);
            if (resource == null) throw protocol();
            streamId(admission, resource);
            return new Answer(body(response), resource,
                    response.headers("X-Stream-Ice-Restart").equals(java.util.Collections.singletonList("1")));
        }
    }

    public void deleteMedia(Admission admission, Ticket ticket, HttpUrl resource) throws IOException {
        deleteMedia(admission, ticket, resource, false);
    }

    void deleteMedia(Admission admission, Ticket ticket, HttpUrl resource, boolean recovering) throws IOException {
        streamId(admission, resource);
        Request.Builder request = mediaRequest(admission, ticket, resource);
        if (recovering) request.header("X-Stream-Recovery", "1");
        try (Response response = execute(request.delete().build())) {
            if (response.code() != 404 && response.code() != 410 && !response.isSuccessful()) throw failure(response);
        }
    }

    private String streamId(Admission admission, HttpUrl resource) throws IOException {
        validateMediaResource(admission, resource);
        if (!resource.encodedPath().matches(".*/webrtc/[0-9]{1,10}")) throw protocol();
        return resource.pathSegments().get(resource.pathSize() - 1);
    }

    String restartIce(Admission admission, Ticket ticket, Answer media, int generation, String offer) throws IOException {
        if (!media.iceRestart || generation <= 0) throw protocol();
        streamId(admission, media.resource);
        Request request = mediaRequest(admission, ticket, media.resource)
                .header("If-Match", "*")
                .header("X-Stream-Ice-Generation", Integer.toString(generation))
                .patch(RequestBody.create(offer.getBytes(StandardCharsets.UTF_8), SDP)).build();
        try (Response response = execute(request)) {
            if (response.code() != 200) throw failure(response);
            if (!"application/sdp".equalsIgnoreCase(response.header("Content-Type"))) throw protocol();
            String sdp = body(response);
            if (!sdp.startsWith("v=0")) throw protocol();
            return sdp;
        }
    }

    private HttpUrl mediaEndpoint(Admission admission, String path) throws IOException {
        HttpUrl result = admission.gateway.resolve("api/host/stream/" + path);
        if (result == null) throw protocol();
        return result;
    }

    private Request.Builder mediaRequest(Admission admission, Ticket ticket, HttpUrl url) throws IOException {
        validateMediaResource(admission, url);
        return new Request.Builder().url(url).header("X-Stream-Media-Ticket", ticket.token)
                .header("Cache-Control", "no-store").header("User-Agent", "StreamKit-Android/1");
    }

    private void validateMediaResource(Admission admission, HttpUrl url) throws IOException {
        HttpUrl base = admission.gateway;
        String prefix = base.encodedPath() + "api/host/stream/";
        String path = url.encodedPath();
        if (!url.scheme().equals(base.scheme()) || !url.host().equals(base.host()) || url.port() != base.port() ||
                !url.username().isEmpty() || !url.password().isEmpty() || url.query() != null || url.fragment() != null ||
                !path.startsWith(prefix) || !path.substring(prefix.length()).matches("profile|webrtc(?:/[0-9]+)?")) {
            throw protocol();
        }
    }

    private void validateTransport(HttpUrl url) {
        if ((!url.isHttps() && !developmentHttp) || (control.isHttps() && !url.isHttps()) ||
                !url.username().isEmpty() || !url.password().isEmpty() || url.query() != null || url.fragment() != null) {
            throw new IllegalArgumentException("Invalid server transport configuration");
        }
    }

    private Request.Builder controlRequest(String path, String authorization) {
        return new Request.Builder().url(control.resolve(path)).header("Authorization", authorization)
                .header("Cache-Control", "no-store").header("User-Agent", "StreamKit-Android/1");
    }

    private JSONObject controlJson(String path, String authorization, String method, String content) throws IOException {
        try (Response response = execute(controlRequest(path, authorization)
                .method(method, RequestBody.create(content, JSON)).build())) { return data(response); }
    }

    private Response execute(Request request) throws IOException {
        return execute(http, request);
    }

    private Response execute(OkHttpClient client, Request request) throws IOException {
        RequestBody body = request.body();
        if (body != null) {
            // TCP route selection may precede transmission. A server response
            // such as 503 with Retry-After: 0 must not replay a managed write.
            request = request.newBuilder().method(request.method(), new SingleSubmissionBody(body)).build();
        }
        // Do not propagate an exception containing request URLs or header values to UI/logging.
        try { return client.newCall(request).execute(); }
        catch (IOException exception) { throw new Failure(0, "TRANSPORT_UNAVAILABLE", transportCause(exception)); }
    }

    private static String transportCause(IOException error) {
        if (error instanceof UnknownHostException) return "DNS";
        if (error instanceof SSLException) return "TLS";
        if (error instanceof SocketTimeoutException) return "SOCKET_TIMEOUT";
        if (error instanceof InterruptedIOException) return "CALL_INTERRUPTED";
        if (error instanceof ConnectException || error instanceof NoRouteToHostException) return "UNREACHABLE";
        if (error instanceof SocketException) return "SOCKET";
        return "IO";
    }

    private static final class SingleSubmissionBody extends RequestBody {
        private final RequestBody body;

        private SingleSubmissionBody(RequestBody body) { this.body = body; }

        @Override public MediaType contentType() { return body.contentType(); }

        @Override public long contentLength() throws IOException { return body.contentLength(); }

        @Override public boolean isOneShot() { return true; }

        @Override public void writeTo(BufferedSink sink) throws IOException { body.writeTo(sink); }
    }

    private static JSONObject data(Response response) throws IOException {
        if (!response.isSuccessful()) throw failure(response);
        try {
            JSONObject envelope = new JSONObject(body(response));
            if (!"ok".equals(envelope.getString("status"))) throw protocol();
            return envelope.getJSONObject("data");
        } catch (JSONException exception) { throw protocol(); }
    }

    private static Failure failure(Response response) {
        // Preserve the protocol discriminator, never the server's message,
        // request metadata or an arbitrary response body that may echo a secret.
        String code = "REQUEST_REJECTED";
        try {
            JSONObject envelope = new JSONObject(body(response));
            Object value = envelope.opt("code");
            if ("error".equals(envelope.optString("status")) && value instanceof String &&
                    ((String) value).matches("[A-Z][A-Z0-9_]{0,63}")) code = (String) value;
        } catch (IOException | JSONException ignored) { }
        return new Failure(response.code(), code);
    }

    private static String body(Response response) throws IOException {
        if (response.body() == null || response.body().contentLength() > MAX_BODY) throw protocol();
        try (InputStream input = response.body().byteStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int length;
            while ((length = input.read(buffer)) != -1) {
                if (output.size() + length > MAX_BODY) throw protocol();
                output.write(buffer, 0, length);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static ConnectionAuthority authority(JSONObject data) throws JSONException, IOException {
        JSONObject connection = data.getJSONObject("connection");
        String role = connection.getString("role");
        if (!"viewer".equals(role) && !"controller".equals(role)) throw protocol();
        Object microphone = data.getJSONObject("audio").get("microphone_enabled");
        if (!(microphone instanceof Boolean)) throw protocol();
        Object stopRemote = data.opt("can_stop_remote");
        if (stopRemote != null && !(stopRemote instanceof Boolean)) throw protocol();
        boolean exhibition = connection.optBoolean("exhibition", false);
        boolean autoMicrophone = exhibition;
        boolean mutePlayback = exhibition;
        if (connection.has("exhibition_startup")) {
            JSONObject startup = connection.getJSONObject("exhibition_startup");
            Object auto = startup.get("auto_microphone");
            Object mute = startup.get("mute_playback");
            if (!(auto instanceof Boolean) || !(mute instanceof Boolean)) throw protocol();
            autoMicrophone = (Boolean) auto;
            mutePlayback = (Boolean) mute;
        }
        return new ConnectionAuthority(data.getString("session_id"), connection.getString("connection_id"),
                credential(data, "connection_token"), integer(data, "revision"), integer(data, "control_epoch"),
                "controller".equals(role) ? ConnectionAuthority.Role.CONTROLLER : ConnectionAuthority.Role.VIEWER,
                (Boolean) microphone, exhibition, autoMicrophone, mutePlayback,
                Boolean.TRUE.equals(stopRemote), data.has("watch_grace_ms") ? integer(data, "watch_grace_ms") : 0);
    }

    private static long integer(JSONObject object, String name) throws JSONException, IOException {
        Object value = object.get(name);
        if (!(value instanceof Number)) throw protocol();
        double number = ((Number) value).doubleValue();
        if (!Double.isFinite(number) || number < 0 || number > 9007199254740991L || number != Math.floor(number)) throw protocol();
        return ((Number) value).longValue();
    }

    private static long positiveId(JSONObject object, String name) throws JSONException, IOException {
        long value = integer(object, name);
        if (value == 0 || value > 0xffffffffL) throw protocol();
        return value;
    }

    private static String credential(JSONObject object, String name) throws JSONException, IOException {
        String value = object.getString(name);
        if (value.isEmpty() || value.length() > 8192 || value.matches("(?s).*\\s.*")) throw protocol();
        return value;
    }

    private static String connectionPath(ConnectionAuthority connection) {
        return "/api/v1/client-sessions/" + connection.sessionId + "/connections/" + connection.connectionId;
    }

    private static Failure protocol() { return new Failure(502, "INVALID_PROTOCOL_RESPONSE"); }
}
