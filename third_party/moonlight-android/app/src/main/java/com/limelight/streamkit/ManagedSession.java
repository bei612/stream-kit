package com.limelight.streamkit;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import com.limelight.nvstream.StreamConfiguration;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;
import org.webrtc.EglBase;
import org.webrtc.PeerConnection;
import org.webrtc.VideoFrame;

/** Main-thread session owner; network calls never block capture revocation or UI lifecycle. */
public final class ManagedSession implements AutoCloseable {

  private static final String TAG = "StreamKitSession";

  public interface Listener {
    void changed(ViewState state);
  }
  interface VideoOutput {
    void frame(VideoFrame frame, SessionContinuity.VideoPresentation playback, ConnectionTrace.Attempt attempt, long epoch);
  }
  /** One immutable projection prevents UI from inventing authority or capture state. */
  public static final class ViewState {
    public final String status;
    public final String exhibitionConnection;
    public final long exhibitionEpoch;
    public final boolean exhibitionAutoMicrophone, exhibitionMutePlayback;
    public final String connectionId;
    public final boolean running, control, microphoneAllowed, microphoneRequested, microphoneLive, microphoneFailed,
        videoReady, awaitingAuthority, recoveringInput, remoteStopPending, nativeTouch;
    public final AuthorityState.RemoteStopAccess remoteStopAccess;
    public final boolean reconnecting;
    ViewState(boolean reconnecting, String status, String connectionId, String exhibitionConnection, long exhibitionEpoch,
        boolean exhibitionAutoMicrophone, boolean exhibitionMutePlayback, boolean running, boolean control,
        boolean microphoneAllowed, boolean microphoneRequested, boolean microphoneLive, boolean microphoneFailed, boolean videoReady,
        boolean awaitingAuthority, boolean recoveringInput, AuthorityState.RemoteStopAccess remoteStopAccess,
        boolean remoteStopPending, boolean nativeTouch) {
      this.reconnecting = reconnecting;
      this.nativeTouch = nativeTouch;
      this.status = status;
      this.connectionId = connectionId;
      this.exhibitionConnection = exhibitionConnection;
      this.exhibitionEpoch = exhibitionEpoch;
      this.exhibitionAutoMicrophone = exhibitionAutoMicrophone;
      this.exhibitionMutePlayback = exhibitionMutePlayback;
      this.running = running;
      this.control = control;
      this.microphoneAllowed = microphoneAllowed;
      this.microphoneRequested = microphoneRequested;
      this.microphoneLive = microphoneLive;
      this.microphoneFailed = microphoneFailed;
      this.videoReady = videoReady;
      this.awaitingAuthority = awaitingAuthority;
      this.recoveringInput = recoveringInput;
      this.remoteStopAccess = remoteStopAccess;
      this.remoteStopPending = remoteStopPending;
    }
  }
  private final Handler main = new Handler(Looper.getMainLooper());
  private final ExecutorService network = Executors.newFixedThreadPool(3);
  private final Context context;
  private final EglBase.Context egl;
  private final VideoOutput video;
  private final Listener listener;
  private final AuthorityState authority = new AuthorityState();
  private final boolean development;
  private final int width, height;
  private ManagedApi api;
  private ConnectionLifetime lifetime;
  private Runnable pendingRetry;
  private ManagedApi.Admission admission;
  private ManagedApi.Ticket ticket;
  private ManagedApi.Answer answer, replacing;
  private ManagedApi.Ticket deferredRetirement;
  private int iceGeneration;
  private boolean restartPending;
  private long qualityWarmupUntil;
  private NativePeer peer;
  private SessionContinuity.VideoPresentation playback;
  private WatchLink link;
  private long operation;
  private SessionContinuity continuity = new SessionContinuity();
  private SessionNetwork monitor;
  private boolean online, transportConnected, probing, notice, noticeScheduled;
  private long refreshId;
  private AtomicReference<ConnectionTrace.Attempt> presentation;
  private final Runnable reveal = () -> {
    if (continuity.showNotice(SystemClock.elapsedRealtime())) {
      notice = true;
      publish();
    }
  };
  private final ConnectionTrace trace = new ConnectionTrace((attempt, stage, current, elapsed) ->
      Log.i(TAG, "stream_timing stage=" + stage + " path=" + attempt.path + " attempt=" + attempt.number
          + " session_id=" + current.sessionId + " connection_id=" + current.connectionId
          + " previous_epoch=" + attempt.previousEpoch + " control_epoch=" + current.controlEpoch
          + " role=" + current.role + " elapsed_ms=" + elapsed + " at_ms=" + (attempt.startedAt + elapsed)));
  private long openingAt;
  private long nextHeartbeat;
  private long openDeadline;
  private boolean running;
  private boolean closed;
  private boolean heartbeatPending;
  private boolean authorityResumeNeeded;
  private boolean recovering;
  private boolean microphoneLive;
  private boolean microphoneEnabledOnPeer;
  private boolean microphoneFailed;
  private boolean videoReady;
  private boolean audible;
  private boolean playbackEnabled = true;
  private org.json.JSONObject viewerSettings = new org.json.JSONObject();

  private int pendingWork;
  // A connected transport derives its text from the current decoded frame and authority.
  private String statusMessage = "等待连接";

  ManagedSession(Context context, EglBase.Context egl, VideoOutput video, int width, int height,
      boolean development, Listener listener) {
    this.context = context.getApplicationContext();
    this.egl = egl;
    this.video = video;
    this.width = width;
    this.height = height;
    this.development = development;
    this.listener = listener;
  }

  public boolean mayStartNewSession() {
    checkThread();
    return !closed && (lifetime == null || lifetime.mayStartNewSession());
  }

  public boolean start(WatchLink link) {
    if (!mayStartNewSession())
      return false;
    stop();
    this.link = link;
    api = new ManagedApi(context, link, development, network);
    lifetime = new ConnectionLifetime();
    continuity = new SessionContinuity();
    online = true;
    running = true;
    monitor = new SessionNetwork(context, main, this::networkChanged);
    monitor.start();
    authority.setForeground(true);
    openingAt = SystemClock.elapsedRealtime();
    openDeadline = openingAt + 120000;
    open(operation);
    return true;
  }

  private void open(long op) {
    show("正在启动应用…");
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    WatchLink requestedLink = link;
    submit(() -> {
      try {
        ManagedApi.Admission joined = client.open(requestedLink);
        long receivedAt = SystemClock.elapsedRealtime();
        main.post(() -> {
          if (!valid(op)) {
            submit(() -> leaveQuietly(client, joined.authority, owner));
            return;
          }
          admission = joined;
          authority.apply(authority.generation(), joined.authority);
          trace.begin(ConnectionTrace.Path.NEW_CONNECTION, joined.authority, openingAt);
          trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, joined.authority, receivedAt);
          publish();
          continuity.confirmed(receivedAt);
          if (continuity.authorityStale(SystemClock.elapsedRealtime())) {
            recover("admission authority expired");
            return;
          }
          nextHeartbeat = 0;
          main.post(pulse);
          prepareMedia(op);
        });
      } catch (Exception error) {
        main.post(() -> {
          if (!valid(op))
            return;
          if (error instanceof ManagedApi.Failure && "DISPLAY_NOT_READY".equals(((ManagedApi.Failure) error).code))
            fail("应用正在等待现场显示器就绪，请稍后重试");
          else if (error instanceof ManagedApi.Failure && ((ManagedApi.Failure) error).status == 503
              && SystemClock.elapsedRealtime() < openDeadline)
            scheduleRetry(op, () -> open(op), 2500);
          else
            fail("无法进入应用，请检查链接或服务器状态");
        });
      }
    });
  }

  private void prepareMedia(long op) {
    show("正在建立音视频连接…");
    ManagedApi client = api.forOperation();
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
            AtomicReference<ConnectionTrace.Attempt> frames = new AtomicReference<>();
            presentation = frames;
            SessionContinuity.VideoPresentation progress = new SessionContinuity.VideoPresentation();
            playback = progress;
            peer = new NativePeer(context, egl, frame -> {
              ConnectionTrace.Attempt attempt = frames.get();
              ConnectionAuthority snapshot = attempt == null || attempt.swapReported.get() ? null : authority.snapshot();
              if (snapshot != null && attempt.matches(snapshot)) video.frame(frame, progress, attempt, snapshot.controlEpoch);
              else video.frame(frame, progress, null, 0);
            }, ice, authority, new NativePeer.Listener() {
              @Override
              public void offerReady(String sdp) {
                if (restartPending) sendIceRestart(op, sdp);
                else sendOffer(op, sdp, false);
              }
              @Override
              public void restartApplied() {
                if (!valid(op) || !restartPending) return;
                restartPending = false;
                Log.i(TAG, "stream_timing stage=ICE_APPLIED generation=" + iceGeneration
                    + " at_ms=" + SystemClock.elapsedRealtime());
                pathChanged();
                wake();
              }
              @Override
              public void pathChanged() {
                if (valid(op) && online && probing && !owner.isStoppingRemotely())
                  peer.requestVideoKeyFrame();
              }
              @Override
              public void connected() {
                if (!valid(op))
                  return;
                transportConnected = true;
                long now = SystemClock.elapsedRealtime();
                progress.connected(now);
                ConnectionAuthority snapshot = authority.snapshot();
                trace.record(ConnectionTrace.Stage.TRANSPORT_READY, snapshot, now);
                if (continuity.authorityStale(now))
                  expireAuthority(now);
                presentation.set(trace.presentation());
                if (online && probing) peer.requestVideoKeyFrame();
                if (online && !probing && videoReady)
                  authority.setTransportReady(authority.generation(), true);
                applyMicrophone();
                if (authority.isAwaitingRefresh())
                  nextHeartbeat = 0;
                if (!owner.isStoppingRemotely())
                  statusMessage = null;
                publish();
              }
              @Override
              public void disconnected() {
                long now = SystemClock.elapsedRealtime();
                if (!valid(op)) return;
                transportConnected = false;
                if (online && !probing) probe(now);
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
                else
                  recover(reason);
              }
              @Override
              public void microphoneFailed() {
                if (!valid(op)) return;
                authority.muteMicrophone();
                microphoneLive = false;
                microphoneEnabledOnPeer = false;
                microphoneFailed = true;
                nextHeartbeat = 0;
                publish();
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
            peer.audible(audible && playbackEnabled);
            peer.createOffer(joined.hostId, joined.appId);
          } catch (Exception error) {
            fail("无法初始化本机音视频设备");
          }
        });
      } catch (Exception error) {
        main.post(() -> { connectionFailure(op, owner, "media preparation", error); });
      }
    });
  }

  private void sendIceRestart(long op, String sdp) {
    if (!valid(op) || !restartPending || !online || lifetime.isStoppingRemotely()) return;
    ManagedApi client = api.forOperation();
    ConnectionAuthority current = authority.snapshot();
    ManagedApi.Admission joined = admission;
    ManagedApi.Answer media = answer;
    int generation = ++iceGeneration;
    submit(() -> {
      try {
        ManagedApi.Ticket fresh = client.ticket(current);
        String remote = client.restartIce(joined, fresh, media, generation, sdp);
        main.post(() -> {
          if (!valid(op) || media != answer || !restartPending || generation != iceGeneration) return;
          ticket = fresh;
          peer.answer(remote, true);
        });
      } catch (Exception error) {
        main.post(() -> {
          if (valid(op) && generation == iceGeneration && restartPending) {
            // An expired media ticket does not imply the viewing grant has been revoked.
            if (error instanceof ManagedApi.Failure
                && "CONNECTION_TERMINATED".equals(((ManagedApi.Failure) error).code))
              terminateConnection(lifetime);
            else
              recover(safeReason("ICE restart", error));
          }
        });
      }
    });
  }

  private void sendOffer(long op, String sdp, boolean retried) {
    if (!valid(op))
      return;
    ManagedApi client = api.forOperation();
    ConnectionLifetime owner = lifetime;
    ManagedApi.Admission joined = admission;
    ConnectionAuthority current = authority.snapshot();
    ManagedApi.Answer old = replacing;
    submit(() -> {
      try {
        ManagedApi.Ticket fresh = client.ticket(current);
        ManagedApi.Answer response = client.offer(joined, fresh, sdp, old == null ? null : old.resource);
        main.post(() -> {
          if (!valid(op)) {
            deleteMedia(client, joined, fresh, response, owner, false);
            return;
          }
          ticket = fresh;
          answer = response;
          replacing = null;
          iceGeneration = 0;
          peer.answer(response.sdp, false);
        });
      } catch (Exception error) {
        main.post(() -> {
          if (!retried && old != null && valid(op) && error instanceof ManagedApi.Failure
              && ((ManagedApi.Failure) error).status == 409) {
            // Same local offer, fresh media ticket. Do not repeat lease recovery.
            scheduleRetry(op, () -> sendOffer(op, sdp, true), SessionContinuity.ATTACH_RETRY_MS);
            return;
          }
          connectionFailure(op, owner, "media offer", error);
        });
      }
    });
  }

  private String connectedStatus(boolean control, boolean awaitingAuthority, boolean recoveringInput) {
    if (!videoReady)
      return "已连接服务器，正在等待应用首帧…";
    if (awaitingAuthority)
      return "已连接 · 正在确认权限";
    if (recoveringInput)
      return "已连接 · 正在恢复操作";
    return control ? "已连接 · 控制中" : "已连接 · 观看中";
  }

  private void interrupted(long now) {
    continuity.interrupted(now);
    if (!noticeScheduled) {
      noticeScheduled = true;
      main.postDelayed(reveal, SessionContinuity.NOTICE_MS);
    }
  }

  private void wake() {
    main.removeCallbacks(pulse);
    if (online && running && !recovering && !lifetime.isStoppingRemotely()) main.post(pulse);
  }

  private void networkChanged(boolean available, long observedAt) {
    if (!running) return;
    long now = SystemClock.elapsedRealtime();
    Log.i(TAG, "stream_timing stage=" + (available ? "NETWORK_READY" : "NETWORK_LOST")
        + " at_ms=" + observedAt + " decision_ms=" + (now - observedAt));
    online = available;
    api = api.networkChanged();
    if (admission == null) return;
    ++refreshId;
    heartbeatPending = false;
    main.removeCallbacks(pulse);
    cancelRetry();
    interrupted(now);
    if (available) continuity.networkAvailable();
    if (recovering || answer == null || peer == null || restartPending) {
      // Incomplete offers and resumes belong to the old network.
      recovering = false;
      recover("network changed during negotiation");
      return;
    }
    if (available) {
      probe(now);
    } else {
      probing = false;
      continuity.clearMediaGrace();
      authority.pauseTransport();
      synchronizeMicrophone();
    }
  }

  private void probe(long now) {
    interrupted(now);
    continuity.clearMediaGrace();
    continuity.disconnected(now);
    probing = true;
    trace.begin(ConnectionTrace.Path.RETAINED_PEER, authority.snapshot(), now);
    presentation.set(trace.presentation());
    peer.beginProbe();
    authority.pauseTransport();
    synchronizeMicrophone();
    peer.requestVideoKeyFrame();
    wake();
  }

  private void presented() {
    if (!online || playback == null || !playback.hasPresented()) return;
    if (probing) {
      if (restartPending || !continuity.freshFrame(playback)) return;
      if (transportConnected)
        trace.record(ConnectionTrace.Stage.TRANSPORT_READY, authority.snapshot(), SystemClock.elapsedRealtime());
      probing = false;
      continuity.clearMediaGrace();
    } else if (videoReady) return;
    videoReady = true;
    qualityWarmupUntil = SystemClock.elapsedRealtime() + SessionContinuity.QUALITY_WARMUP_MS;
    if (continuity.authorityStale(SystemClock.elapsedRealtime())) expireAuthority(SystemClock.elapsedRealtime());
    if (transportConnected && !lifetime.isStoppingRemotely()) {
      authority.setTransportReady(authority.generation(), true);
      applyMicrophone();
    }
    publish();
  }

  private final Runnable pulse = new Runnable() {
    @Override
    public void run() {
      if (!running || !online || admission == null || recovering || lifetime.isStoppingRemotely())
        return;
      long now = SystemClock.elapsedRealtime();
      long delay = continuity.nextPulse(now, heartbeatPending, nextHeartbeat);
      if (continuity.authorityStale(now) && expireAuthority(now))
        synchronizeMicrophone();
      if (peer != null && playback != null) {
        presented();
        delay = Math.min(delay, peer.sample(now, playback, probing,
            probing || !videoReady || now < qualityWarmupUntil));
        if (probing) {
          boolean traffic = peer.receivingVideo();
          boolean canRestart = answer != null && answer.iceRestart && !continuity.leaseElapsed(now);
          SessionContinuity.Repair repair = continuity.repair(now, traffic, canRestart);
          if (repair == SessionContinuity.Repair.RESTART_ICE) {
            restartPending = peer.restartIce();
            if (!restartPending) {
              recover("ICE signaling unavailable");
              return;
            }
          } else if (repair == SessionContinuity.Repair.REBUILD) {
            recover(traffic ? "no presentation on retained peer" : "no video packets on retained peer");
            return;
          }
          delay = Math.min(delay, continuity.repairDelay(now, traffic));
        } else {
          SessionContinuity.VideoAction action = playback.check(now);
          if (action == SessionContinuity.VideoAction.REQUEST_KEY_FRAME) {
            peer.requestVideoKeyFrame();
          } else if (action == SessionContinuity.VideoAction.RECONNECT) {
            recover("video presentation stalled");
            return;
          }
          delay = Math.min(delay, playback.nextCheck(now));
        }
      }
      long watchGraceMs = activeWatchGrace();
      if (watchGraceMs > 0 && continuity.watchGraceElapsed(now, watchGraceMs)) {
        recover("viewing lease grace elapsed");
        return;
      }
      if (peer != null && !peer.controlReady() && authority.canSendInput() && peer.synchronizeControl())
        publish();
      if (!heartbeatPending && now >= nextHeartbeat && continuity.mayHeartbeat(now))
        refreshAuthority(now, watchGraceMs > 0 && (authorityResumeNeeded || continuity.leaseElapsed(now)));
      main.postDelayed(this, delay);
    }
  };

  private long activeWatchGrace() {
    ConnectionAuthority current = authority.snapshot();
    return peer != null && answer != null && videoReady && current != null ? current.watchGraceMs : 0;
  }

  private void refreshAuthority(long sentAt, boolean resumeOnlyAuthority) {
    heartbeatPending = true;
    long request = ++refreshId;
    long op = operation, generation = authority.generation();
    nextHeartbeat = sentAt + SessionContinuity.HEARTBEAT_MS;
    ManagedApi client = api.forOperation();
    ConnectionLifetime owner = lifetime;
    ConnectionAuthority current = authority.snapshot();
    boolean microphone = authority.canSendMicrophone(), live = microphoneLive;
    submit(() -> {
      try {
        ConnectionAuthority snapshot = resumeOnlyAuthority ? client.resume(current) : client.heartbeat(current, microphone, live);
        main.post(() -> {
          if (!valid(op) || request != refreshId)
            return;
          heartbeatPending = false;
          if (SessionContinuity.authorityTooOld(sentAt, SystemClock.elapsedRealtime())) {
            Log.w(TAG, "Discarded elapsed authority reply: " + (resumeOnlyAuthority ? "resume" : "heartbeat"));
            expireAuthority(SystemClock.elapsedRealtime());
            synchronizeMicrophone();
            return;
          }
          try {
            ConnectionAuthority previous = authority.snapshot();
            NativePeer inputOwner = peer;
            boolean resetInput = false;
            if (authority.apply(generation, snapshot)) {
              continuity.confirmed(sentAt);
              trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, snapshot, SystemClock.elapsedRealtime());
              authorityResumeNeeded = false;
              if (previous.controlEpoch != snapshot.controlEpoch) {
                nextHeartbeat = 0;
                if (inputOwner != null)
                  resetInput = inputOwner.pauseControlForEpochChange();
              }
              if (resumeOnlyAuthority) nextHeartbeat = 0; // Republish fresh capture state to the managed input route.
            } else
              nextHeartbeat = 0;
            applyMicrophone();
            publish();
            if (resetInput && peer == inputOwner) inputOwner.localInputReset();
          } catch (Exception error) {
            fail("服务器权限状态异常，已停止连接");
          }
        });
      } catch (Exception error) {
        main.post(() -> {
          if (!valid(op) || request != refreshId) {
            if (error instanceof ManagedApi.Failure
                && "CONNECTION_TERMINATED".equals(((ManagedApi.Failure) error).code))
              terminateConnection(owner);
            return;
          }
          heartbeatPending = false;
          long now = SystemClock.elapsedRealtime();
          String stage = resumeOnlyAuthority ? "authority resume" : "heartbeat";
          String reason = safeReason(stage, error);
          Log.w(TAG, reason + " after " + (now - sentAt) + " ms");
          if (terminalAuthorityFailure(error)) {
            terminateConnection(owner);
            return;
          }
          long watchGraceMs = activeWatchGrace();
          boolean expired = expiredAuthority(error);
          boolean retryable = retryableHeartbeat(error);
          if (retryable || watchGraceMs > 0) {
            SessionContinuity.HeartbeatFailure action = continuity.retryableHeartbeatFailed(now, watchGraceMs);
            if (action != SessionContinuity.HeartbeatFailure.RECOVER && (!expired || watchGraceMs > 0)) {
              // A valid grant survives one transient request failure. A known expired or
              // malformed grant stops local control while the existing media peer is retained.
              authorityResumeNeeded |= expired || action == SessionContinuity.HeartbeatFailure.RESUME_AUTHORITY;
              nextHeartbeat = 0;
              if ((expired || !retryable || action != SessionContinuity.HeartbeatFailure.RETRY_WITH_AUTHORITY)
                  && expireAuthority(now)) synchronizeMicrophone();
              return;
            }
          }
          recover(reason);
        });
      }
    });
  }

  private static boolean retryableHeartbeat(Exception error) {
    if (error instanceof ManagedApi.Failure) {
      ManagedApi.Failure failure = (ManagedApi.Failure) error;
      return SessionContinuity.transientHeartbeat(failure.status, failure.code);
    }
    return error instanceof IOException;
  }

  private static boolean expiredAuthority(Exception error) {
    if (!(error instanceof ManagedApi.Failure)) return false;
    String code = ((ManagedApi.Failure) error).code;
    return "CONNECTION_LEASE_EXPIRED".equals(code) || "CONNECTION_EXPIRED".equals(code);
  }

  private static boolean terminalAuthorityFailure(Exception error) {
    if (!(error instanceof ManagedApi.Failure)) return false;
    int status = ((ManagedApi.Failure) error).status;
    return status == 401 || status == 403 || (status == 410 && !expiredAuthority(error));
  }

  private static String safeReason(String stage, Exception error) {
    if (!(error instanceof ManagedApi.Failure)) return stage + " transport failure";
    ManagedApi.Failure failure = (ManagedApi.Failure) error;
    return stage + " HTTP " + failure.status + " " + failure.code
        + (failure.transportCause == null ? "" : " " + failure.transportCause);
  }

  private void recover(String reason) {
    if (!running || recovering || admission == null)
      return;
    Log.i(TAG, "Recovering viewer connection: " + reason);
    trace.begin(ConnectionTrace.Path.REBUILT_PEER, authority.snapshot(), SystemClock.elapsedRealtime());
    interrupted(SystemClock.elapsedRealtime());
    recovering = true;
    api.cancelRecovery();
    long op = ++operation;
    main.removeCallbacks(pulse);
    cancelRetry();
    authority.pauseTransport();
    closeMedia();
    heartbeatPending = false;
    authorityResumeNeeded = false;
    publish();
    if (online && !lifetime.isStoppingRemotely())
      scheduleRetry(op, () -> resume(op), continuity.rebuildDelay());
  }

  private void resume(long op) {
    if (!valid(op) || !online || lifetime.isStoppingRemotely())
      return;
    ManagedApi client = api.forOperation();
    ConnectionLifetime owner = lifetime;
    ConnectionAuthority current = authority.snapshot();
    long sentAt = SystemClock.elapsedRealtime(), generation = authority.generation();
    submit(() -> {
      try {
        ConnectionAuthority snapshot = client.resume(current);
        main.post(() -> {
          if (!valid(op))
            return;
          try {
            if (!authority.apply(generation, snapshot)) {
              recovering = false;
              recover("resume authority superseded");
              return;
            }
          } catch (Exception error) {
            fail("恢复连接时权限校验失败");
            return;
          }
          continuity.confirmed(sentAt);
          trace.record(ConnectionTrace.Stage.AUTHORITY_CONFIRMED, snapshot, SystemClock.elapsedRealtime());
          recovering = false;
          if (continuity.authorityStale(SystemClock.elapsedRealtime())) {
            recover("resume authority expired");
            return;
          }
          nextHeartbeat = 0;
          main.post(pulse);
          prepareMedia(op);
        });
      } catch (Exception error) {
        main.post(() -> {
          if (!valid(op)) {
            connectionFailure(op, owner, "resume", error);
            return;
          }
          if (error instanceof ManagedApi.Failure
              && (((ManagedApi.Failure) error).status == 401
                  || ((ManagedApi.Failure) error).status == 403
                  || ((ManagedApi.Failure) error).status == 410)) {
            terminateConnection(owner);
          } else if (valid(op)) {
            recovering = false;
            recover(safeReason("media recovery resume", error));
          }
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
    if (authority.completeMicrophoneRequest(request, permissionGranted && audible))
      microphoneFailed = false;
    synchronizeMicrophone();
  }

  public void muteMicrophone() {
    checkThread();
    authority.muteMicrophone();
    microphoneFailed = false;
    synchronizeMicrophone();
  }

  private void applyMicrophone() {
    boolean allowed = authority.canSendMicrophone();
    if (peer != null && allowed != microphoneEnabledOnPeer)
      microphoneEnabledOnPeer = peer.setMicrophone(allowed);
    if (!allowed) microphoneLive = false;
  }

  private void synchronizeMicrophone() {
    applyMicrophone();
    nextHeartbeat = 0;
    publish();
  }

  public boolean sendInput(byte[] packet) {
    checkThread();
    NativePeer owner = peer;
    if (owner == null) return false;
    boolean wasReady = owner.controlReady();
    boolean sent = owner.sendControl(packet);
    if (wasReady && owner.awaitingLocalInputReset()) {
      // The viewer resets its local gestures when it sees control pause. Run
      // after the input callback so the reset cannot interrupt that gesture's code.
      main.post(() -> {
        if (peer != owner) return;
        publish();
        owner.localInputReset();
      });
    }
    return sent;
  }
  public boolean isRunning() {
    return running;
  }
  public boolean shouldResumeOnForeground() {
    return running && lifetime.mayResumeOnForeground();
  }
  boolean nativeTouchAvailable() {
    return answer != null && answer.nativeTouch;
  }

  public boolean canControl() {
    return peer != null && peer.controlReady() && authority.canSendInput();
  }
  public ConnectionAuthority remoteStopAuthority() {
    checkThread();
    ConnectionAuthority current = authority.snapshot();
    return authority.remoteStopAccess() == AuthorityState.RemoteStopAccess.AVAILABLE ? current : null;
  }

  public boolean hasRemoteStopAuthority(ConnectionAuthority confirmed) {
    ConnectionAuthority current = remoteStopAuthority();
    return confirmed != null && current != null && confirmed.sessionId.equals(current.sessionId) &&
        confirmed.connectionId.equals(current.connectionId) && confirmed.controlEpoch == current.controlEpoch;
  }

  public void stopRemote(ConnectionAuthority confirmed) {
    checkThread();
    if (!hasRemoteStopAuthority(confirmed) || !lifetime.beginRemoteStop())
      return;
    ConnectionAuthority current = remoteStopAuthority();
    ManagedApi client = api;
    ConnectionLifetime owner = lifetime;
    main.removeCallbacks(pulse);
    ++refreshId;
    heartbeatPending = false;
    authority.pauseTransport();
    muteMicrophone();
    show("正在停止远端应用…");
    submit(() -> {
      try {
        boolean stopped = client.stopRemote(current);
        main.post(() -> {
          owner.finishRemoteStop(true);
          if (closed || lifetime != owner)
            return;
          if (running)
            stop();
          show(stopped ? "远端应用和串流已停止" : "已退出串流，服务器仍在确认远端应用是否停止");
        });
      } catch (IOException error) {
        main.post(() -> {
          owner.finishRemoteStop(false);
          if (closed || lifetime != owner)
            return;
          if (running) {
            if (recovering) {
              recovering = false;
              recover("remote stop unconfirmed");
            } else if (online) probe(SystemClock.elapsedRealtime());
          }
          show("未确认远端应用已停止，请先查看当前串流状态");
        });
      }
    });
  }

  public boolean microphoneRequested() {
    return authority.microphoneRequested();
  }
  public void viewerSettings(org.json.JSONObject settings) {
    checkThread();
    viewerSettings = settings;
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
    authority.setMicrophoneFocus(granted);
    synchronizeMicrophone();
    if (peer != null)
      peer.audible(granted && playbackEnabled);
  }

  public void stop() {
    checkThread();
    ++operation;
    running = false;
    if (monitor != null) monitor.close();
    monitor = null;
    if (api != null) api.cancelRecovery();
    main.removeCallbacks(reveal);
    noticeScheduled = notice = false;
    recovering = false;
    heartbeatPending = false;
    authorityResumeNeeded = false;
    trace.clear();
    main.removeCallbacks(pulse);
    cancelRetry();
    ConnectionAuthority previous = authority.snapshot();
    ManagedApi previousApi = api;
    ConnectionLifetime previousLifetime = lifetime;
    authority.stop();
    closeMedia();
    admission = null;
    if (previous != null && previousApi != null && previousLifetime != null)
      previousLifetime.cleanup(() -> submit(() -> leaveQuietly(previousApi, previous, previousLifetime)));
    show(previousLifetime != null && previousLifetime.isStoppingRemotely() ? "正在停止远端应用…" : "已断开连接");
  }

  private void closeMedia() {
    continuity.clearMediaGrace();
    restartPending = false;
    videoReady = probing = transportConnected = false;
    presentation = null;
    playback = null;
    if (peer != null) {
      peer.close();
      peer = null;
    }
    microphoneLive = false;
    microphoneEnabledOnPeer = false;
    microphoneFailed = false;
    // Preserve the previous resource across offline retries. The replacement offer
    // can retire exactly that attachment even if DELETE was lost during handover.
    if (answer != null && ticket != null && admission != null && !lifetime.terminated) {
      replacing = answer;
      deferredRetirement = ticket;
    }
    if (deferredRetirement != null && online) {
      deleteMedia(api, admission, deferredRetirement, replacing, lifetime, running && recovering);
      deferredRetirement = null;
    }
    if (!running) {
      replacing = null;
      deferredRetirement = null;
    }
    answer = null;
    ticket = null;
  }

  private void deleteMedia(ManagedApi client, ManagedApi.Admission joined,
      ManagedApi.Ticket credential, ManagedApi.Answer media, ConnectionLifetime owner, boolean recovering) {
    owner.cleanup(() -> submit(() -> {
      if (owner.terminated)
        return;
      try {
        client.deleteMedia(joined, credential, media.resource, recovering);
      } catch (IOException error) {
        Log.w(TAG, safeReason("media retirement", error));
      }
    }));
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
  private void connectionFailure(long op, ConnectionLifetime owner, String source, Exception error) {
    if (error instanceof ManagedApi.Failure) {
      ManagedApi.Failure failure = (ManagedApi.Failure) error;
      if ((failure.status == 410 && "CONNECTION_TERMINATED".equals(failure.code))
          || (valid(op) && (failure.status == 401 || (failure.status == 410 && !expiredAuthority(error))))) {
        terminateConnection(owner);
        return;
      }
    }
    // Explicit lease expiry and legacy ambiguous expiry may resume this same
    // connection. Only a definitive resume rejection is terminal; transient
    // network failures must not manufacture a server-termination verdict.
    if (valid(op))
      recover(safeReason(source, error));
  }
  private void terminateConnection(ConnectionLifetime owner) {
    owner.terminated = true;
    // An explicit terminal response also cancels recovery of this connection.
    // A stale 401 only rejects its old credential and cannot reach this path.
    // A late response for a previous start cannot stop its replacement.
    if (!running || lifetime != owner)
      return;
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
    statusMessage = value;
    publish();
  }
  private void publish() {
    ConnectionAuthority current = authority.snapshot();
    boolean control = peer != null && peer.synchronizeControl();
    if (control)
      trace.record(ConnectionTrace.Stage.CONTROL_READY, current, SystemClock.elapsedRealtime());
    boolean awaitingAuthority = authority.isAwaitingController();
    boolean recoveringInput = peer != null && !control && authority.canSendInput();
    boolean microphoneAllowed = (control || recoveringInput) && current != null && current.microphoneEnabled;
    if (microphoneLive)
      trace.record(ConnectionTrace.Stage.MICROPHONE_LIVE, current, SystemClock.elapsedRealtime());
    if (running && online && videoReady && !probing && transportConnected
        && !authority.isAwaitingRefresh() && !recoveringInput && !lifetime.isStoppingRemotely()) {
      continuity.restored();
      main.removeCallbacks(reveal);
      noticeScheduled = notice = false;
    }
    listener.changed(new ViewState(notice && !lifetime.isStoppingRemotely(), statusMessage != null ? statusMessage : connectedStatus(control, awaitingAuthority, recoveringInput),
        current == null ? null : current.connectionId,
        current != null && current.exhibition ? current.connectionId : null,
        current != null && current.exhibition ? current.controlEpoch : 0,
        current != null && current.exhibitionAutoMicrophone,
        current != null && current.exhibitionMutePlayback, running, control,
        microphoneAllowed, authority.microphoneRequested(),
        microphoneLive, microphoneFailed, videoReady, awaitingAuthority, recoveringInput,
        authority.remoteStopAccess(),
        lifetime != null && lifetime.isStoppingRemotely(), nativeTouchAvailable()));
  }

  private boolean expireAuthority(long time) {
    if (!authority.expireAuthority()) return false;
    trace.authorityExpired(authority.snapshot(), time);
    return true;
  }

  void surfaceSwapped(ConnectionTrace.Attempt attempt, long epoch, long time) {
    checkThread();
    trace.surfaceSwapped(attempt, authority.snapshot(), epoch, time);
    if (attempt == trace.presentation()) presented();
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
