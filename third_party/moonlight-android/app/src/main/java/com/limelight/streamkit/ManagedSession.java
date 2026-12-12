package com.limelight.streamkit;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import com.limelight.nvstream.StreamConfiguration;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.webrtc.EglBase;
import org.webrtc.PeerConnection;
import org.webrtc.VideoSink;

/** Main-thread session owner; network calls never block capture revocation or UI lifecycle. */
public final class ManagedSession implements AutoCloseable {
  private static final long AUTHORITY_MAX_AGE_MS = 12000;
  private static final long HEARTBEAT_RETRY_MS = 1000;
  private final RecoveryPolicy recovery = new RecoveryPolicy();
  private ConnectivityManager.NetworkCallback networkListener;
  private boolean paused;
  private boolean opening;
  private boolean outage;
  private boolean rejoining;
  public interface Listener {
    void changed(ViewState state);
  }
  /** One immutable projection prevents UI from inventing authority or capture state. */
  public static final class ViewState {
    public final String status;
    public final String exhibitionConnection;
    public final String connectionId;
    public final boolean running, control, microphoneAllowed, microphoneRequested, microphoneLive,
        videoReady, canStopRemote, remoteStopPending;
    ViewState(String status, String connectionId, String exhibitionConnection, boolean running, boolean control, boolean microphoneAllowed,
        boolean microphoneRequested, boolean microphoneLive, boolean videoReady, boolean canStopRemote, boolean remoteStopPending) {
      this.status = status;
      this.connectionId = connectionId;
      this.exhibitionConnection = exhibitionConnection;
      this.running = running;
      this.control = control;
      this.microphoneAllowed = microphoneAllowed;
      this.microphoneRequested = microphoneRequested;
      this.microphoneLive = microphoneLive;
      this.videoReady = videoReady;
      this.canStopRemote = canStopRemote;
      this.remoteStopPending = remoteStopPending;
    }
  }
  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService network = Executors.newFixedThreadPool(3);
  private final Context context;
  private final EglBase.Context egl;
  private final VideoSink sink;
  private final Listener listener;
  private final AuthorityState authority = new AuthorityState();
  private final MediaSetupDeadline mediaSetupDeadline = new MediaSetupDeadline();
  private final boolean development;
  private final int width, height;
  private ManagedApi api;
  // A start owns one remote connection across transport-recovery operations.
  // Old asynchronous cleanup keeps its own marker, never the next start's state.
  private static final class ConnectionLifetime {
    volatile boolean terminated;
    long terminalOperation = -1;
  }
  private ConnectionLifetime lifetime;
  private Runnable pendingRetry;
  private Runnable mediaSetupTimeout;
  private ManagedApi.Admission admission;
  private ManagedApi.Ticket ticket;
  private ManagedApi.Answer answer;
  private NativePeer peer;
  private WatchLink link;
  private long operation;
  private long lastAuthority;
  private long nextHeartbeat;
  private boolean running;
  private boolean closed;
  private boolean heartbeatPending;
  private boolean recovering;
  private boolean remoteStopPending;
  private boolean microphoneLive;
  private boolean videoReady;
  private boolean audible;
  private boolean playbackEnabled = true;
  private org.json.JSONObject viewerSettings = new org.json.JSONObject();
  private int pendingWork;
  private String status = "等待连接";

  public ManagedSession(Context context, EglBase.Context egl, VideoSink sink, int width, int height,
      boolean development, Listener listener) {
    this.context = context.getApplicationContext();
    this.egl = egl;
    this.sink = sink;
    this.width = width;
    this.height = height;
    this.development = development;
    this.listener = listener;
  }

  public void start(WatchLink link) {
    checkThread();
    if (closed)
      return;
    stop();
    this.link = link;
    api = new ManagedApi(context, link, development);
    lifetime = new ConnectionLifetime();
    running = true;
    authority.setForeground(true);
    watchNetwork();
    open(operation);
  }

  private void watchNetwork() {
    if (Build.VERSION.SDK_INT < 24 || networkListener != null) return;
    ConnectivityManager manager = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
    if (manager == null) return;
    ConnectivityManager.NetworkCallback listener = new ConnectivityManager.NetworkCallback() {
      @Override public void onAvailable(Network network) {
        main.post(() -> {
          if (networkListener != this || paused || !running || pendingRetry == null) return;
          main.removeCallbacks(pendingRetry);
          pendingRetry.run();
        });
      }
    };
    try {
      manager.registerDefaultNetworkCallback(listener);
      networkListener = listener;
    } catch (RuntimeException unavailable) {
      Log.w("StreamKit", "Network notifications unavailable, using timed retries");
    }
  }

  private void unwatchNetwork() {
    if (networkListener == null) return;
    ConnectivityManager manager = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
    try {
      if (manager != null) manager.unregisterNetworkCallback(networkListener);
    } catch (IllegalArgumentException ignored) {
      // The system already removed the callback.
    }
    networkListener = null;
  }

  private void open(long op) {
    if (paused) return;
    opening = true;
    show("正在启动应用…");
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    WatchLink requestedLink = link;
    submit(() -> {
      try {
        ManagedApi.Admission joined = client.open(requestedLink);
        main.post(() -> {
          if (!valid(op)) {
            submit(() -> leaveQuietly(client, joined.authority, owner));
            return;
          }
          opening = false;
          admission = joined;
          authority.apply(authority.generation(), joined.authority);
          if (paused) {
            authority.suspend();
            return;
          }
          publish();
          lastAuthority = SystemClock.elapsedRealtime();
          nextHeartbeat = 0;
          main.post(pulse);
          prepareMedia(op);
        });
      } catch (Exception error) {
        main.post(() -> {
          if (!valid(op))
            return;
          opening = false;
          if (retryOpen(error)) {
            if (paused) return;
            show("正在等待服务器连接…");
            long delay = recovery.nextDelay();
            recordRecovery("STARTUP_UNAVAILABLE", delay);
            scheduleRetry(op, () -> open(op), delay);
          } else {
            if (error instanceof ManagedApi.Failure) {
              ManagedApi.Failure failure = (ManagedApi.Failure) error;
              android.util.Log.w("StreamKit", "Cold start failed: " + failure.status + " " + failure.code);
            }
            fail("无法进入应用，请检查链接或服务器状态");
          }
        });
      }
    });
  }

  static boolean retryOpen(Exception error) {
    if (!(error instanceof ManagedApi.Failure)) return false;
    ManagedApi.Failure failure = (ManagedApi.Failure) error;
    return failure.status == 503 || failure.status == 429 ||
        (failure.status == 0 && "STARTUP_ROUTE_UNAVAILABLE".equals(failure.code));
  }

  private void prepareMedia(long op) {
    mediaSetupDeadline.start(SystemClock.elapsedRealtime());
    watchMediaSetup(op, "MEDIA_SETUP_TIMEOUT");
    show("正在建立音视频连接…");
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    ManagedApi.Admission joined = admission;
    ConnectionAuthority current = authority.snapshot();
    org.json.JSONObject preferences = viewerSettings;
    submit(() -> {
      try {
        ManagedApi.Ticket fresh = client.ticket(current);
        List<PeerConnection.IceServer> ice =
            MediaProfile.iceServers(client.iceConfiguration(joined, fresh));
        StreamConfiguration settings = MediaProfile.settings(
            ViewerSettings.mediaProfile(client.profile(joined, fresh), preferences), width, height);
        main.post(() -> {
          if (!valid(op))
            return;
          ticket = fresh;
          try {
            peer = new NativePeer(context, egl, sink, ice, authority, new NativePeer.Listener() {
              @Override
              public void offerReady(String sdp) {
                sendOffer(op, sdp);
              }
              @Override
              public void connected() {
                if (!valid(op))
                  return;
                cancelMediaSetupTimeout();
                authority.setTransportReady(authority.generation(), true);
                show(authority.canSendInput() ? "已连接 · 控制中" : "已连接 · 观看中");
              }
              @Override
              public void failed(String reason) {
                if (!valid(op))
                  return;
                // Reconnecting the transport cannot repair an unavailable
                // local output device. Use the existing terminal state so a
                // successful ICE handshake cannot hide a repeated audio error.
                if ("AUDIO_PLAYOUT_INIT_FAILED".equals(reason)
                    || "AUDIO_PLAYOUT_START_FAILED".equals(reason)
                    || "AUDIO_PLAYOUT_FAILED".equals(reason))
                  fail("音频输出不可用，请检查设备或声音设置后重新连接");
                else if (NativePeer.VIDEO_STALLED.equals(reason) || mediaSetupTimeout != null)
                  recoverMedia(reason);
                else
                  recover(reason);
              }
              @Override
              public void frameReceived() {
                if (valid(op)) {
                  videoReady = true;
                  publish();
                }
              }
              @Override
              public void microphoneState(boolean live) {
                if (!valid(op))
                  return;
                microphoneLive = live && authority.canSendMicrophone();
                nextHeartbeat = 0;
                publish();
              }
            }, settings, preferences);
            peer.microphoneGainDb(ViewerSettings.microphoneGainDb(viewerSettings));
            peer.audible(audible && playbackEnabled);
            peer.createOffer(joined.hostId, joined.appId);
          } catch (Exception error) {
            fail("无法初始化本机音视频设备");
          }
        });
      } catch (Exception error) {
        main.post(() -> connectionFailure(op, owner, error, "MEDIA_PREPARE_API"));
      }
    });
  }

  private void sendOffer(long op, String sdp) {
    if (!valid(op))
      return;
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    ManagedApi.Admission joined = admission;
    ConnectionAuthority current = authority.snapshot();
    submit(() -> {
      try {
        ManagedApi.Ticket fresh = client.ticket(current);
        ManagedApi.Answer response = client.offer(joined, fresh, sdp);
        main.post(() -> {
          if (!valid(op)) {
            deleteQuietly(client, joined, fresh, response, owner);
            return;
          }
          ticket = fresh;
          answer = response;
          mediaSetupDeadline.receivedAnswer(SystemClock.elapsedRealtime());
          watchMediaSetup(op, "REMOTE_SDP_ICE_DTLS_TIMEOUT");
          peer.answer(response.sdp);
        });
      } catch (Exception error) {
        main.post(() -> connectionFailure(op, owner, error, "MEDIA_OFFER_API"));
      }
    });
  }

  private void watchMediaSetup(long op, String reason) {
    cancelMediaSetupTimeout();
    mediaSetupTimeout = () -> {
      mediaSetupTimeout = null;
      if (valid(op))
        recoverMedia(reason);
    };
    main.postDelayed(mediaSetupTimeout, mediaSetupDeadline.remaining(SystemClock.elapsedRealtime()));
  }

  private void cancelMediaSetupTimeout() {
    if (mediaSetupTimeout != null) {
      main.removeCallbacks(mediaSetupTimeout);
      mediaSetupTimeout = null;
    }
  }

  private final Runnable pulse = new Runnable() {
    @Override
    public void run() {
      if (!running || admission == null || recovering)
        return;
      long now = SystemClock.elapsedRealtime();
      if (outage && peer != null && peer.hasStableVideo(now)) {
        recordRecovery("VIDEO_STABLE", 0);
        outage = false;
        recovery.reset();
      }
      if (now - lastAuthority >= AUTHORITY_MAX_AGE_MS) {
        recover("AUTHORITY_HEARTBEAT_TIMEOUT");
        return;
      }
      if (!heartbeatPending && now >= nextHeartbeat)
        heartbeat();
      main.postDelayed(this, 500);
    }
  };

  private void heartbeat() {
    heartbeatPending = true;
    long op = operation, generation = authority.generation(),
         sentAt = SystemClock.elapsedRealtime();
    nextHeartbeat = sentAt + 5000;
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    ConnectionAuthority current = authority.snapshot();
    boolean microphone = authority.canSendMicrophone(), live = microphoneLive;
    submit(() -> {
      try {
        ConnectionAuthority snapshot = client.heartbeat(current, microphone, live);
        main.post(() -> {
          if (!valid(op))
            return;
          heartbeatPending = false;
          try {
            if (authority.apply(generation, snapshot))
              lastAuthority = sentAt;
            if (peer != null && !authority.canSendMicrophone()) {
              peer.setMicrophone(false);
              microphoneLive = false;
            }
            if (peer != null && !recovering && status.startsWith("已连接"))
              status = authority.canSendInput() ? "已连接 · 控制中" : "已连接 · 观看中";
            publish();
          } catch (Exception error) {
            fail("服务器权限状态异常，已停止连接");
          }
        });
      } catch (Exception error) {
        main.post(() -> {
          if (valid(op)) {
            heartbeatPending = false;
            long now = SystemClock.elapsedRealtime();
            if (retryHeartbeat(error, now - lastAuthority)) {
              nextHeartbeat = now + HEARTBEAT_RETRY_MS;
              return;
            }
          }
          connectionFailure(op, owner, error, "AUTHORITY_HEARTBEAT_API");
        });
      }
    });
  }

  static boolean retryHeartbeat(Exception error, long authorityAgeMs) {
    if (authorityAgeMs < 0 || authorityAgeMs + HEARTBEAT_RETRY_MS >= AUTHORITY_MAX_AGE_MS)
      return false;
    if (error instanceof ManagedApi.Failure) {
      ManagedApi.Failure failure = (ManagedApi.Failure) error;
      if ("INVALID_PROTOCOL_RESPONSE".equals(failure.code)) return false;
      return failure.status == 0 || failure.status == 408 || failure.status == 502
          || failure.status == 503 || failure.status == 504;
    }
    return error instanceof java.net.SocketTimeoutException;
  }

  private void recover(String reason) {
    recover(reason, "连接中断，正在重新连接…");
  }

  private void recoverMedia(String reason) {
    recover(reason, "正在恢复音视频连接…");
  }

  private void recover(String reason, String status) {
    if (!running || recovering || paused || admission == null)
      return;
    if (remoteStopPending) {
      // Media may stop before the HTTP acknowledgement. Only this generation
      // can consume the acknowledgement, never a replacement connection.
      lifetime.terminalOperation = operation + 1;
      stop();
      show("正在确认远端停止状态");
      return;
    }
    recovering = true;
    long op = ++operation;
    main.removeCallbacks(pulse);
    authority.suspend();
    closeMedia();
    heartbeatPending = false;
    show(status);
    long delay = recovery.nextDelay();
    recordRecovery(reason, delay);
    scheduleRetry(op, () -> resume(op), delay);
  }

  private void resume(long op) {
    if (!valid(op))
      return;
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    ConnectionAuthority current = authority.snapshot();
    WatchLink requestedLink = link;
    boolean renew = rejoining;
    long sentAt = SystemClock.elapsedRealtime(), generation = authority.generation();
    submit(() -> {
      try {
        ConnectionAuthority snapshot = renew ? client.rejoin(requestedLink, current) : client.resume(current);
        main.post(() -> {
          if (!valid(op))
            return;
          try {
            if (!authority.apply(generation, snapshot)) throw new IllegalArgumentException();
          } catch (Exception error) {
            fail("恢复连接时权限校验失败");
            return;
          }
          lastAuthority = sentAt;
          rejoining = false;
          recovering = false;
          nextHeartbeat = 0;
          main.post(pulse);
          prepareMedia(op);
        });
      } catch (Exception error) {
        main.post(() -> {
          if (!valid(op)) {
            connectionFailure(op, owner, error, "AUTHORITY_RESUME_API");
            return;
          }
          if (error instanceof ManagedApi.Failure) {
            ManagedApi.Failure failure = (ManagedApi.Failure) error;
            if (!renew && RecoveryPolicy.rejoinRequired(failure)) {
              rejoining = true;
              resume(op);
              return;
            }
            if (!RecoveryPolicy.transientFailure(failure)) {
              terminateConnection(owner);
              return;
            }
          }
          recovering = false;
          recover(renew ? "AUTHORITY_REJOIN_API" : "AUTHORITY_RESUME_API");
        });
      }
    });
  }

  public AuthorityState.MicrophoneRequest beginMicrophoneRequest() {
    checkThread();
    return authority.beginMicrophoneRequest();
  }

  public void microphone(AuthorityState.MicrophoneRequest request, boolean permissionGranted) {
    checkThread();
    authority.completeMicrophoneRequest(request, permissionGranted && audible);
    synchronizeMicrophone();
  }

  public void muteMicrophone() {
    checkThread();
    authority.muteMicrophone();
    synchronizeMicrophone();
  }

  private void synchronizeMicrophone() {
    if (peer != null)
      peer.setMicrophone(authority.canSendMicrophone());
    if (!authority.canSendMicrophone())
      microphoneLive = false;
    nextHeartbeat = 0;
    publish();
  }

  public boolean sendInput(byte[] packet) {
    checkThread();
    return peer != null && peer.sendControl(packet);
  }
  public boolean isRunning() {
    return running;
  }
  public boolean canControl() {
    return authority.canSendInput();
  }
  public ConnectionAuthority remoteStopAuthority() {
    checkThread();
    ConnectionAuthority current = authority.snapshot();
    return canControl() && current != null && current.canStopRemote ? current : null;
  }

  public boolean hasRemoteStopAuthority(ConnectionAuthority confirmed) {
    ConnectionAuthority current = remoteStopAuthority();
    return confirmed != null && current != null && confirmed.sessionId.equals(current.sessionId) &&
        confirmed.connectionId.equals(current.connectionId) && confirmed.controlEpoch == current.controlEpoch;
  }

  public interface RemoteStopResult {
    void accepted(boolean confirmedStopped);
  }

  public void stopRemote(ConnectionAuthority confirmed, RemoteStopResult onStopped) {
    checkThread();
    if (remoteStopPending || !hasRemoteStopAuthority(confirmed))
      return;
    ConnectionAuthority current = remoteStopAuthority();
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    remoteStopPending = true;
    muteMicrophone();
    show("正在停止远端应用…");
    submit(() -> {
      try {
        boolean stopped = client.stopRemote(current);
        main.post(() -> {
          // Transport recovery retains this connection. An explicit stop or
          // a replacement connection must not be closed by an old response.
          if (closed || !(running && lifetime == owner || !running && owner.terminalOperation == operation))
            return;
          owner.terminated = true;
          if (running)
            stop();
          // Both 200 and 202 acknowledge the explicit exit. Only 200 confirms
          // completion on the host. An old response cannot close a new stream.
          onStopped.accepted(stopped);
        });
      } catch (IOException error) {
        main.post(() -> {
          if (closed || !running || lifetime != owner)
            return;
          remoteStopPending = false;
          nextHeartbeat = 0;
          show("未确认远端应用已停止，请先查看当前串流状态");
        });
      }
    });
  }

  public boolean microphoneRequested() {
    return authority.canSendMicrophone();
  }
  public void viewerSettings(org.json.JSONObject settings) {
    checkThread();
    viewerSettings = settings;
    if (peer != null)
      peer.microphoneGainDb(ViewerSettings.microphoneGainDb(settings));
  }
  public void playback(boolean enabled) {
    checkThread();
    playbackEnabled = enabled;
    if (peer != null)
      peer.audible(audible && enabled);
  }
  public void statistics(java.util.function.Consumer<String> result) {
    checkThread();
    long op = operation;
    if (peer != null)
      peer.statistics(text -> {
        if (valid(op))
          result.accept(text);
      });
    else
      result.accept("尚未连接");
  }
  public void audioFocus(boolean granted) {
    checkThread();
    audible = granted;
    if (!granted)
      muteMicrophone();
    if (peer != null)
      peer.audible(granted && playbackEnabled);
  }

  // Retain identity while backgrounded. A foreground transition may resume but never
  // bypass revocation by opening a new connection for an existing viewer.
  public void pauseViewing() {
    checkThread();
    if (!running || paused) return;
    if (remoteStopPending) {
      stop();
      return;
    }
    paused = true;
    if (!opening) ++operation;
    cancelRetry();
    main.removeCallbacks(pulse);
    authority.setForeground(false);
    closeMedia();
    heartbeatPending = false;
    show("已暂停观看");
  }

  public void resumeViewing() {
    checkThread();
    if (!running || !paused) return;
    paused = false;
    authority.setForeground(true);
    if (opening) return;
    if (admission == null) {
      open(operation);
      return;
    }
    recovering = true;
    show("正在恢复连接…");
    resume(operation);
  }

  private void recordRecovery(String reason, long delay) {
    String event = System.currentTimeMillis() + " op=" + operation + " " + reason + " retryMs=" + delay;
    Log.w("StreamKit", event);
    // Only fixed internal reason codes; never persist credentials, SDP or server text.
    android.content.SharedPreferences history =
        context.getSharedPreferences("streamkit-recovery", Context.MODE_PRIVATE);
    int eventIndex = (history.getInt("last", -1) + 1) % 64;
    android.content.SharedPreferences.Editor edit = history.edit();
    if (!outage) {
      edit.putString("first_failure", event);
      outage = true;
    }
    edit.putInt("last", eventIndex).putString("event_" + eventIndex, event).apply();
  }

  public void stop() {
    checkThread();
    ++operation;
    running = false;
    recovering = false;
    remoteStopPending = false;
    heartbeatPending = false;
    recovery.reset();
    outage = false;
    paused = false;
    opening = false;
    rejoining = false;
    unwatchNetwork();
    main.removeCallbacks(pulse);
    cancelRetry();
    ConnectionAuthority previous = authority.snapshot();
    ManagedApi previousApi = api;
    ConnectionLifetime previousLifetime = lifetime;
    authority.stop();
    closeMedia();
    admission = null;
    lifetime = null;
    if (previous != null && previousApi != null && previousLifetime != null
        && !previousLifetime.terminated)
      submit(() -> leaveQuietly(previousApi, previous, previousLifetime));
    show("已断开连接");
  }

  private void closeMedia() {
    cancelMediaSetupTimeout();
    videoReady = false;
    if (peer != null) {
      peer.close();
      peer = null;
    }
    microphoneLive = false;
    if (answer != null && ticket != null && admission != null && !lifetime.terminated)
      deleteQuietly(api, admission, ticket, answer, lifetime);
    answer = null;
    ticket = null;
  }

  private void deleteQuietly(ManagedApi client, ManagedApi.Admission joined,
      ManagedApi.Ticket credential, ManagedApi.Answer media, ConnectionLifetime owner) {
    submit(() -> {
      if (owner.terminated)
        return;
      try {
        client.deleteMedia(joined, credential, media.resource);
      } catch (IOException ignored) {
      }
    });
  }
  private static void leaveQuietly(
      ManagedApi client, ConnectionAuthority connection, ConnectionLifetime owner) {
    if (owner.terminated)
      return;
    try {
      client.leave(connection);
    } catch (IOException ignored) {
    }
  }
  private boolean valid(long op) {
    return running && !closed && operation == op;
  }
  private void connectionFailure(long op, ConnectionLifetime owner, Exception error, String reason) {
    if (error instanceof ManagedApi.Failure) {
      ManagedApi.Failure failure = (ManagedApi.Failure) error;
      if (valid(op) && RecoveryPolicy.rejoinRequired(failure)) {
        rejoining = true;
        recover(reason);
        return;
      }
      boolean resumableGone = "CONNECTION_LEASE_EXPIRED".equals(failure.code)
          || "CONNECTION_EXPIRED".equals(failure.code);
      if ((failure.status == 410 && "CONNECTION_TERMINATED".equals(failure.code))
          || (valid(op) && (failure.status == 401 || failure.status == 403 || (failure.status == 410 && !resumableGone)))) {
        Log.d("StreamKit", "Ending session connection: " + reason + " status=" + failure.status);
        terminateConnection(owner);
        return;
      }
    }
    // Explicit lease expiry and legacy ambiguous expiry may resume this same
    // connection. Only a definitive resume rejection is terminal; transient
    // network failures must not manufacture a server-termination verdict.
    if (valid(op)) {
      if (mediaSetupTimeout != null
          && ("MEDIA_PREPARE_API".equals(reason) || "MEDIA_OFFER_API".equals(reason)))
        recoverMedia(reason);
      else
        recover(reason);
    }
  }
  private void terminateConnection(ConnectionLifetime owner) {
    owner.terminated = true;
    // An explicit terminal response also cancels recovery of this connection.
    // A stale 401 only rejects its old credential and cannot reach this path.
    // A late response for a previous start cannot stop its replacement.
    if (!running || lifetime != owner)
      return;
    owner.terminalOperation = operation + 1;
    stop();
    show("观看连接已结束，请重新打开观看链接");
  }
  private void scheduleRetry(long op, Runnable task, long delay) {
    cancelRetry();
    pendingRetry = () -> {
      pendingRetry = null;
      if (valid(op))
        task.run();
    };
    main.postDelayed(pendingRetry, delay);
  }
  private void cancelRetry() {
    if (pendingRetry != null)
      main.removeCallbacks(pendingRetry);
    pendingRetry = null;
  }
  private void fail(String message) {
    stop();
    show(message);
  }
  private void show(String value) {
    status = value;
    publish();
  }
  private void publish() {
    ConnectionAuthority current = authority.snapshot();
    boolean control = authority.canSendInput();
    listener.changed(new ViewState(status, current == null ? null : current.connectionId, current != null && current.exhibition ? current.connectionId : null, running, control,
        control && current != null && current.microphoneEnabled, authority.canSendMicrophone(),
        microphoneLive, videoReady,
        control && current != null && current.canStopRemote, remoteStopPending));
  }
  private void submit(Runnable task) {
    checkThread();
    pendingWork++;
    network.execute(() -> {
      try {
        task.run();
      } finally {
        // Results are posted before this completion on the same Handler. Late-result
        // cleanup can therefore enqueue its own work before the executor is drained.
        main.post(() -> {
          pendingWork--;
          if (closed && pendingWork == 0)
            network.shutdown();
        });
      }
    });
  }
  private static void checkThread() {
    if (Looper.myLooper() != Looper.getMainLooper())
      throw new IllegalStateException("Session commands must use main looper");
  }
  @Override
  public void close() {
    if (closed)
      return;
    stop();
    closed = true;
    if (pendingWork == 0)
      network.shutdown();
  }
}
