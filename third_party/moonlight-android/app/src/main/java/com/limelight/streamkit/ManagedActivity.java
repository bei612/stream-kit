package com.limelight.streamkit;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.hardware.input.InputManager;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.*;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import com.limelight.BuildConfig;
import com.limelight.binding.audio.AndroidAudioRenderer;
import com.limelight.binding.input.KeyboardTranslator;
import java.util.HashMap;
import java.util.Map;
import org.webrtc.EglBase;

/** Native application entry. Does not expose upstream standalone GameStream pairing. */
public final class ManagedActivity extends Activity {
  private ViewerChrome chrome;
  private ViewerSettings preferences;
  private EglBase egl;
  private ManagedVideoSurface video;
  private ManagedSession session;
  private TextView status;
  private EditText address;
  private Button connect, microphone;
  private LinearLayout entry;
  private WatchLink currentLink;
  private WatchLinkStore bookmarks;
  private int entryGeneration;
  private boolean resumeOnStart;
  private AuthorityState.MicrophoneRequest pendingMicrophoneRequest;
  private AlertDialog remoteStopDialog;
  private ConnectionAuthority remoteStopConfirmation;
  private int microphonePermissionCode = 100;
  private ViewerPointer touch;
  private RemoteKeyboard remoteKeyboard;
  private TextView statistics;
  private final android.os.Handler chromeHandler =
      new android.os.Handler(android.os.Looper.getMainLooper());
  private boolean fullscreen, statisticsVisible;
  private Boolean previousControl;
  private FrameLayout mediaArea;
  private int frameWidth, frameHeight;
  private AudioManager audio;
  private AudioFocusOwner audioFocusOwner;
  private long audioFocusGeneration;
  private boolean resumed;
  private ViewerBackApi33 viewerBack;
  private ManagedInput input;
  private KeyboardTranslator keyboard;
  private InputManager devices;
  private final Map<Short, Byte> pressedKeys = new HashMap<>();

  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    setVolumeControlStream(AudioManager.STREAM_MUSIC);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    getWindow().setSoftInputMode(Build.VERSION.SDK_INT >= 30
            ? WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
            : WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    if (Build.VERSION.SDK_INT >= 30)
      getWindow().setDecorFitsSystemWindows(false);
    preferences = new ViewerSettings(this);
    chrome = new ViewerChrome(this);
    chrome.configure(preferences);
    status = chrome.status;
    address = chrome.address;
    entry = chrome.entry;
    connect = chrome.connect;
    microphone = chrome.microphone;
    Button forget = chrome.forget, disconnect = chrome.disconnect;
    mediaArea = chrome.media;
    egl = EglBase.create();
    video = new ManagedVideoSurface(this, egl.getEglBaseContext(), (width, height) -> {
      frameWidth = width;
      frameHeight = height;
      if (touch != null)
        touch.dimensions(width, height);
      fitVideo();
    }, (attempt, epoch, time) -> runOnUiThread(() -> {
      if (session != null) session.surfaceSwapped(attempt, epoch, time);
    }));
    mediaArea.addView(video, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
    mediaArea.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
      if (r - l != oldR - oldL || b - t != oldB - oldT)
        fitVideo();
    });
    setContentView(chrome.root);
    int width = getResources().getDisplayMetrics().widthPixels;
    int height = getResources().getDisplayMetrics().heightPixels;
    session = new ManagedSession(
        this, egl.getEglBaseContext(), video::frame, width, height, BuildConfig.DEBUG, stateView -> {
          boolean firstVideo = entry.getVisibility() != View.GONE && stateView.videoReady;
          chrome.state(stateView, video::clearImage);
          updateViewerBack();
          chrome.showTouchRoute(stateView.control && preferences.text("touchMode", "direct").equals("direct"),
              stateView.nativeTouch);
          if (remoteStopDialog != null && !session.hasRemoteStopAuthority(remoteStopConfirmation)) {
            takeRemoteStopDialog().dismiss();
            if (resumed)
              Toast.makeText(this, "控制权已变化，未发送停止请求", Toast.LENGTH_LONG).show();
          }
          if (!java.util.Objects.equals(microphoneConnection, stateView.connectionId)) {
            microphoneConnection = stateView.connectionId;
            exhibitionMicMuted = false;
          }
          if (!java.util.Objects.equals(exhibitionConnection, stateView.exhibitionConnection) ||
              exhibitionEpoch != stateView.exhibitionEpoch) {
            exhibitionConnection = stateView.exhibitionConnection;
            exhibitionEpoch = stateView.exhibitionEpoch;
            exhibitionMicAttempted = false;
            applyPlayback(exhibitionConnection == null ? preferences.enabled("audioEnabled", true)
                                                       : !stateView.exhibitionMutePlayback);
          }
          if (!stateView.running && audioFocusOwner != null)
            releaseAudioFocus();
          if (!stateView.awaitingAuthority && !stateView.recoveringInput) {
            if (stateView.running && stateView.videoReady && previousControl != null
                && previousControl != stateView.control) {
              Toast
                  .makeText(this,
                      stateView.control ? "已获得控制权，可操作应用和主动开启麦克风"
                                        : "控制权已收回，已停止输入和麦克风，仅可观看",
                      Toast.LENGTH_LONG)
                  .show();
            }
            previousControl = stateView.running && stateView.videoReady ? stateView.control : null;
          }
          chrome.changeServer.setEnabled(!stateView.running && currentLink != null);
          if (firstVideo && preferences.enabled("enterFullscreenOnStreamStart", false))
            setFullscreen(true);
          if (!stateView.control && remoteKeyboard != null)
            remoteKeyboard.hideKeyboard();
          if (!stateView.microphoneAllowed)
            pendingMicrophoneRequest = null;
          boolean controlRecovering = stateView.awaitingAuthority || stateView.recoveringInput;
          microphone.setEnabled(pendingMicrophoneRequest == null && (stateView.control && stateView.microphoneAllowed
              || controlRecovering && stateView.microphoneRequested));
          microphone.setAlpha(microphone.isEnabled() ? 1f : .45f);
          if (!stateView.control) {
            pressedKeys.clear();
            if (touch != null)
              touch.cancel();
            if (Build.VERSION.SDK_INT >= 26)
              video.releasePointerCapture();
          }
          microphone.setText(controlRecovering
              ? (stateView.microphoneRequested ? "麦克风已暂停 · 关闭" : "麦克风暂停 · 等待控制恢复")
              : ViewerChrome.microphoneLabel(stateView.control, stateView.microphoneAllowed,
                  pendingMicrophoneRequest != null, stateView.microphoneRequested, stateView.microphoneLive, stateView.microphoneFailed));
          connect.setEnabled(!stateView.running && !stateView.remoteStopPending);
          if (!stateView.microphoneAllowed) exhibitionMicAttempted = false;
          if (stateView.exhibitionAutoMicrophone && !exhibitionMicMuted && resumed && stateView.control && stateView.microphoneAllowed &&
              hasMicrophonePermission() && !exhibitionMicAttempted && !stateView.microphoneRequested) {
            exhibitionMicAttempted = true;
            requestSessionMicrophone();
          }
        });
    audio = (AudioManager) getSystemService(AUDIO_SERVICE);
    bookmarks = new WatchLinkStore(this, BuildConfig.DEBUG);
    bookmarks.load((saved, unreadable) -> {
      if (entryGeneration != 0 || address.length() != 0)
        return;
      if (saved != null) {
        currentLink = saved;
        savedLinkHint();
      } else if (unreadable)
        status.setText("已保存链接无法读取，请重新粘贴");
    });
    forget.setOnClickListener(view -> {
      ++entryGeneration;
      currentLink = null;
      chrome.changeServer.setEnabled(false);
      address.setText("");
      address.setHint("粘贴管理员提供的固定观看链接");
      bookmarks.clear();
      resumeOnStart = false;
      pendingMicrophoneRequest = null;
      session.stop();
      releaseAudioFocus();
    });
    chrome.changeServer.setOnClickListener(view -> changeServerAddress());
    input = new ManagedInput(packet -> session.sendInput(packet));
    keyboard = new KeyboardTranslator();
    devices = (InputManager) getSystemService(INPUT_SERVICE);
    devices.registerInputDeviceListener(keyboard, null);
    ViewerCursor cursor = new ViewerCursor(this, video);
    mediaArea.addView(cursor, new FrameLayout.LayoutParams(-1, -1));
    touch = new ViewerPointer(input, video, cursor, preferences, () -> session.canControl(), () -> session.nativeTouchAvailable());
    video.setOnTouchListener(touch);
    video.setOnGenericMotionListener(touch);
    video.setFocusableInTouchMode(true);
    if (Build.VERSION.SDK_INT >= 26)
      video.setOnCapturedPointerListener((view, event) -> touch.captured(event));
    bindViewerTools();
    connect.setOnClickListener(view -> connect(address.getText().toString()));
    disconnect.setOnClickListener(view -> {
      resumeOnStart = false;
      pendingMicrophoneRequest = null;
      touch.cancel();
      remoteKeyboard.hideKeyboard();
      if (Build.VERSION.SDK_INT >= 26)
        video.releasePointerCapture();
      releaseKeys();
      session.stop();
      releaseAudioFocus();
    });
    chrome.stopRemote.setOnClickListener(view -> {
      ConnectionAuthority confirmed = session.remoteStopAuthority();
      if (confirmed == null || remoteStopDialog != null)
        return;
      AlertDialog prompt = new AlertDialog.Builder(this)
          .setTitle("停止远端应用并退出")
          .setMessage("这会停止远端应用，并结束所有设备的串流。")
          .setNegativeButton("取消", null)
          .setPositiveButton("停止并退出", (dialog, which) -> {
            // Dialog dismissal is asynchronous. Consume it before stopRemote pauses
            // transport and synchronously publishes the loss of input readiness.
            if (dialog != remoteStopDialog)
              return;
            takeRemoteStopDialog();
            if (session.stopRemote(confirmed, this::exitAfterRemoteStop))
              resumeOnStart = false;
            else
              Toast.makeText(this, "控制权已变化，未发送停止请求", Toast.LENGTH_LONG).show();
          })
          .create();
      prompt.setOnDismissListener(dialog -> {
        if (remoteStopDialog == prompt)
          takeRemoteStopDialog();
      });
      remoteStopDialog = prompt;
      remoteStopConfirmation = confirmed;
      prompt.show();
    });
    chrome.cancel.setOnClickListener(view -> disconnect.performClick());
    microphone.setEnabled(false);
    microphone.setOnClickListener(view -> {
      if (session.microphoneRequested()) {
        exhibitionMicMuted = true;
        session.muteMicrophone();
        return;
      }
      exhibitionMicMuted = false;
      requestSessionMicrophone();
    });
    readIntent(getIntent());
  }

  private AlertDialog takeRemoteStopDialog() {
    AlertDialog prompt = remoteStopDialog;
    remoteStopDialog = null;
    remoteStopConfirmation = null;
    return prompt;
  }

  private void exitAfterRemoteStop(boolean stopped) {
    if (!stopped)
      Toast.makeText(getApplicationContext(), "已退出串流，服务器仍在确认远端应用是否停止", Toast.LENGTH_LONG).show();
    // A watch link can place this activity in a different app's task.
    if (isTaskRoot())
      finishAndRemoveTask();
    else
      finish();
  }

  private boolean hasMicrophonePermission() {
    return Build.VERSION.SDK_INT < 23 ||
        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
  }

  private void requestSessionMicrophone() {
    if (pendingMicrophoneRequest != null) return;
    AuthorityState.MicrophoneRequest request = session.beginMicrophoneRequest();
    if (request == null)
      return;
    if (!hasMicrophonePermission()) {
      pendingMicrophoneRequest = request;
      microphone.setText("等待系统麦克风授权");
      microphone.setEnabled(false);
      microphonePermissionCode =
          microphonePermissionCode == 65535 ? 100 : microphonePermissionCode + 1;
      requestPermissions(
          new String[] {Manifest.permission.RECORD_AUDIO}, microphonePermissionCode);
    } else
      enableMicrophone(request);
  }

  private boolean sessionRunning() {
    return session != null && session.isRunning();
  }
  private void connect(String enteredLink) {
    // A link delivered in the background must not queue a reopen during stop.
    if (!session.mayStartNewSession())
      return;
    // A newly supplied intent supersedes a pending resume of the old link.
    resumeOnStart = false;
    try {
      String entered = enteredLink.trim();
      if (!entered.isEmpty() || currentLink == null) {
        currentLink = WatchLink.parse(entered, BuildConfig.DEBUG);
        int generation = ++entryGeneration;
        bookmarks.save(currentLink, saved -> {
          if (!saved && generation == entryGeneration)
            Toast.makeText(this, "链接仅供本次使用，无法安全保存到设备", Toast.LENGTH_LONG).show();
        });
      }
      address.setText("");
      savedLinkHint();
      if (resumed)
        startViewingSession();
      else {
        pendingMicrophoneRequest = null;
        session.stop();
        releaseAudioFocus();
        resumeOnStart = true;
      }
    } catch (IllegalArgumentException error) {
      status.setText(BuildConfig.DEBUG ? "观看链接格式不正确" : "请使用有效的 HTTPS 观看链接");
    }
  }
  private void startViewingSession() {
    if (!resumed || currentLink == null)
      return;
    resumeOnStart = false;
    pendingMicrophoneRequest = null;
    session.viewerSettings(preferences.snapshot());
    // start() first closes the previous generation. Acquire only after that
    // teardown, so an old stopped callback cannot abandon the new focus owner.
    if (session.start(currentLink))
      acquireAudioFocus();
  }
  private void savedLinkHint() {
    address.setHint("当前应用 · " + currentLink.origin());
    chrome.changeServer.setEnabled(!sessionRunning());
  }
  private void changeServerAddress() {
    if (currentLink == null || sessionRunning())
      return;
    WatchLink original = currentLink;
    int originalGeneration = entryGeneration;
    EditText endpoint = new EditText(this);
    endpoint.setSingleLine(true);
    endpoint.setInputType(
        android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
    endpoint.setText(currentLink.origin().toString());
    endpoint.setSelectAllOnFocus(true);
    android.app.AlertDialog dialog =
        new android.app.AlertDialog.Builder(this)
            .setTitle("修改服务器地址")
            .setMessage("填写服务器的新 HTTPS 地址和端口，保留当前应用的观看密钥。服务器沿用原 CA "
                + "信任时，无需重装 App 或证书。")
            .setView(endpoint)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存地址", null)
            .create();
    dialog.setOnShowListener(ignored
        -> dialog.getButton(android.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
      if (entryGeneration != originalGeneration || currentLink != original || sessionRunning()) {
        dialog.dismiss();
        return;
      }
      try {
        WatchLink next = original.withOrigin(endpoint.getText().toString(), BuildConfig.DEBUG);
        currentLink = next;
        int generation = ++entryGeneration;
        bookmarks.save(next, saved -> {
          if (!saved && generation == entryGeneration)
            Toast.makeText(this, "地址仅供本次使用，无法安全保存到设备", Toast.LENGTH_LONG).show();
        });
        address.setText("");
        savedLinkHint();
        status.setText("服务器地址已更新，点击连接应用");
        dialog.dismiss();
      } catch (IllegalArgumentException error) {
        endpoint.setError("请输入有效的 HTTPS 服务器地址，例如 https://192.168.1.10:9000");
      }
    }));
    dialog.show();
  }
  private String exhibitionConnection;
  private String microphoneConnection;
  private long exhibitionEpoch;
  private boolean exhibitionMicAttempted;
  private boolean exhibitionMicMuted;
  private boolean soundEnabled;

  private void applyPlayback(boolean enabled) {
    soundEnabled = enabled;
    session.playback(enabled);
    chrome.sound.setText(enabled ? "声音已开启" : "声音已关闭");
  }

  private void enableMicrophone(AuthorityState.MicrophoneRequest request) {
    if (!session.canControl()) {
      session.microphone(request, false);
      return;
    }
    if (!acquireAudioFocus()) {
      session.microphone(request, false);
      Toast.makeText(this, "音频正在被其他应用使用", Toast.LENGTH_SHORT).show();
      return;
    }
    session.microphone(request, true);
  }
  @Override
  public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
    super.onRequestPermissionsResult(request, permissions, results);
    if (request == microphonePermissionCode && pendingMicrophoneRequest != null) {
      // Permission results can precede onResume. Preserve only this original
      // authority-bound request until we can legally acquire foreground focus.
      if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED && !resumed)
        return;
      AuthorityState.MicrophoneRequest pending = pendingMicrophoneRequest;
      pendingMicrophoneRequest = null;
      if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
        enableMicrophone(pending);
      else
        session.microphone(pending, false);
    }
  }
  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    readIntent(intent);
  }
  private void readIntent(Intent intent) {
    if (intent != null && intent.getData() != null) {
      String link = intent.getDataString();
      // Capability is not retained in the Activity's relaunch intent or saved-instance bundle.
      intent.setData(null);
      connect(link);
    }
  }
  @Override
  protected void onResume() {
    super.onResume();
    resumed = true;
    updateViewerBack();
    // Android 15+ requires a foreground app for audio-focus acquisition.
    if (resumeOnStart && currentLink != null)
      startViewingSession();
    else if (sessionRunning())
      acquireAudioFocus();
    if (pendingMicrophoneRequest != null && Build.VERSION.SDK_INT >= 23
        && checkSelfPermission(Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED) {
      AuthorityState.MicrophoneRequest pending = pendingMicrophoneRequest;
      pendingMicrophoneRequest = null;
      enableMicrophone(pending);
    }
    chromeHandler.removeCallbacks(updateStatistics);
    if (statisticsVisible)
      chromeHandler.post(updateStatistics);
  }
  @Override
  protected void onPause() {
    resumed = false;
    updateViewerBack();
    super.onPause();
  }
  @Override
  protected void onStop() {
    resumed = false;
    pendingMicrophoneRequest = null;
    chromeHandler.removeCallbacks(updateStatistics);
    remoteKeyboard.hideKeyboard();
    resumeOnStart = session.shouldResumeOnForeground();
    touch.cancel();
    releaseKeys();
    if (sessionRunning())
      session.stop();
    releaseAudioFocus();
    super.onStop();
  }
  @Override
  protected void onDestroy() {
    resumed = false;
    updateViewerBack();
    resumeOnStart = false;
    pendingMicrophoneRequest = null;
    if (remoteStopDialog != null)
      takeRemoteStopDialog().dismiss();
    releaseAudioFocus();
    devices.unregisterInputDeviceListener(keyboard);
    bookmarks.close();
    session.close();
    video.release();
    egl.release();
    super.onDestroy();
  }
  @Override
  public boolean dispatchKeyEvent(KeyEvent event) {
    int code = event.getKeyCode();
    if (session != null && session.canControl() && entry.getVisibility() == View.GONE
        && !chrome.isOpen() && code != KeyEvent.KEYCODE_BACK && code != KeyEvent.KEYCODE_VOLUME_UP
        && code != KeyEvent.KEYCODE_VOLUME_DOWN && code != KeyEvent.KEYCODE_VOLUME_MUTE
        && !KeyEvent.isGamepadButton(code)
        && (event.getAction() == KeyEvent.ACTION_DOWN || event.getAction() == KeyEvent.ACTION_UP)) {
      short key = keyboard.translate(code, event.getDeviceId());
      if (key != 0) {
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        byte flags = (byte) (keyboard.hasNormalizedMapping(code, event.getDeviceId()) ? 0 : 1);
        byte modifiers = (byte) ((event.isShiftPressed() ? 1 : 0) | (event.isCtrlPressed() ? 2 : 0)
            | (event.isAltPressed() ? 4 : 0) | (event.isMetaPressed() ? 8 : 0));
        if (down && event.getRepeatCount() == 0) {
          input.sendKey(key, true, modifiers, flags);
          pressedKeys.put(key, flags);
        } else if (!down && pressedKeys.remove(key) != null)
          input.sendKey(key, false, modifiers, flags);
        return true;
      }
    }
    return super.dispatchKeyEvent(event);
  }
  @Override
  public void onWindowFocusChanged(boolean focused) {
    super.onWindowFocusChanged(focused);
    if (focused && resumed && sessionRunning())
      acquireAudioFocus();
    if (!focused) {
      releaseKeys();
      if (touch != null)
        touch.cancel();
    }
  }
  private void releaseKeys() {
    if (input != null)
      for (Map.Entry<Short, Byte> key : pressedKeys.entrySet())
        input.sendKey(key.getKey(), false, (byte) 0, key.getValue());
    pressedKeys.clear();
  }
  private void bindViewerTools() {
    chrome.onOpening = () -> {
      releaseKeys();
      touch.cancel();
      if (remoteKeyboard != null)
        remoteKeyboard.hideKeyboard();
      if (Build.VERSION.SDK_INT >= 26)
        video.releasePointerCapture();
    };
    remoteKeyboard = new RemoteKeyboard(this, new RemoteKeyboard.Output() {
      @Override
      public void text(String value) {
        if (session.canControl())
          input.sendText(value);
      }
      @Override
      public void key(int key) {
        sendKey(key);
      }
    });
    chrome.root.addView(remoteKeyboard, new FrameLayout.LayoutParams(1, 1, Gravity.TOP));
    chrome.keyboard.setOnClickListener(view -> {
      if (session.canControl()) {
        chrome.close();
        remoteKeyboard.showKeyboard();
      }
    });
    chrome.keycode.setOnClickListener(view -> showKeyPicker());
    chrome.pointer.setEnabled(Build.VERSION.SDK_INT >= 26);
    chrome.pointer.setOnClickListener(view -> {
      if (Build.VERSION.SDK_INT >= 26 && session.canControl()) {
        chrome.close();
        video.requestFocus();
        if (video.hasPointerCapture())
          video.releasePointerCapture();
        else
          video.requestPointerCapture();
      }
    });
    chrome.fullscreen.setOnClickListener(view -> setFullscreen(!fullscreen));
    chrome.sound.setOnClickListener(view -> {
      boolean enabled = !soundEnabled;
      if (exhibitionConnection == null) preferences.set("audioEnabled", enabled);
      applyPlayback(enabled);
    });
    applyPlayback(preferences.enabled("audioEnabled", true));
    statistics = label("", 12, Color.WHITE);
    statistics.setTypeface(Typeface.MONOSPACE);
    statistics.setPadding(dp(10), dp(8), dp(10), dp(8));
    statistics.setBackgroundColor(0xb0101826);
    statistics.setVisibility(View.GONE);
    FrameLayout.LayoutParams statsPosition =
        new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.RIGHT);
    statsPosition.setMargins(dp(12), dp(12), dp(12), 0);
    chrome.root.addView(statistics, statsPosition);
    chrome.stats.setOnClickListener(view -> {
      statisticsVisible = !statisticsVisible;
      statistics.setVisibility(statisticsVisible ? View.VISIBLE : View.GONE);
      chromeHandler.removeCallbacks(updateStatistics);
      if (statisticsVisible)
        chromeHandler.post(updateStatistics);
      chrome.close();
    });
    chrome.settings.setOnClickListener(view -> showViewerSettings());
    chrome.idleSettings.setOnClickListener(view -> showViewerSettings());
    bindMode(chrome.mouseMode, "mouseMode",
        new String[] {"relative", "follow", "localCursor", "pointAndDrag"}, "follow");
    bindMode(chrome.touchMode, "touchMode",
        new String[] {"direct", "mouseRelative", "localCursor"}, "direct");
  }
  private void showViewerSettings() {
    releaseKeys();
    touch.cancel();
    org.json.JSONObject before = preferences.snapshot();
    WatchLink activeLink = sessionRunning() ? currentLink : null;
    new ViewerSettingsDialog(this, preferences).show(activeLink != null, () -> {
      org.json.JSONObject updated = preferences.snapshot();
      touch.configure();
      session.viewerSettings(updated);
      chrome.configure(preferences);
      if (activeLink != null && currentLink == activeLink && sessionRunning()
          && ViewerSettings.requiresReconnect(before, updated)) {
        chrome.close();
        startViewingSession();
      }
    });
  }
  private void bindMode(Spinner spinner, String key, String[] values, String fallback) {
    for (int i = 0; i < values.length; i++)
      if (values[i].equals(preferences.text(key, fallback)))
        spinner.setSelection(i);
    spinner.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
      @Override
      public void onNothingSelected(AdapterView<?> parent) {}
      @Override
      public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
        if (!values[position].equals(preferences.text(key, fallback))) {
          touch.cancel();
          preferences.set(key, values[position]);
          touch.configure();
          chrome.showTouchRoute(session.canControl() && preferences.text("touchMode", "direct").equals("direct"),
              session.nativeTouchAvailable());
        }
      }
    });
  }
  private void sendKey(int key) {
    if (!session.canControl())
      return;
    input.sendKey((short) key, true, (byte) 0, (byte) 0);
    input.sendKey((short) key, false, (byte) 0, (byte) 0);
  }
  private void showKeyPicker() {
    if (!session.canControl())
      return;
    LinearLayout container = new LinearLayout(this);
    container.setOrientation(LinearLayout.VERTICAL);
    container.setPadding(dp(16), 0, dp(16), 0);
    EditText search = new EditText(this);
    search.setHint("搜索按键，如 Enter、F1、A");
    search.setSingleLine(true);
    container.addView(search);
    java.util.List<String> names = new java.util.ArrayList<>();
    final java.util.Map<String, Integer> keys = new java.util.HashMap<>();
    for (int key = 1; key <= 255; key++) {
      String name = key >= 65 && key <= 90 ? String.valueOf((char) key)
          : key >= 48 && key <= 57         ? String.valueOf((char) key)
          : key >= 112 && key <= 135       ? "F" + (key - 111)
                                           : String.format(java.util.Locale.ROOT, "VK_%02X", key);
      switch (key) {
        case 8:
          name = "Backspace";
          break;
        case 9:
          name = "Tab";
          break;
        case 13:
          name = "Enter";
          break;
        case 16:
          name = "Shift";
          break;
        case 17:
          name = "Ctrl";
          break;
        case 18:
          name = "Alt";
          break;
        case 27:
          name = "Esc";
          break;
        case 32:
          name = "Space";
          break;
        case 37:
          name = "Left";
          break;
        case 38:
          name = "Up";
          break;
        case 39:
          name = "Right";
          break;
        case 40:
          name = "Down";
          break;
        case 46:
          name = "Delete";
          break;
        case 91:
          name = "Win";
          break;
      }
      names.add(name);
      keys.put(name, key);
    }
    ArrayAdapter<String> adapter =
        new ArrayAdapter<>(this, android.R.layout.simple_list_item_1, names);
    ListView list = new ListView(this);
    list.setAdapter(adapter);
    container.addView(list, new LinearLayout.LayoutParams(-1, dp(280)));
    android.app.AlertDialog dialog = new android.app.AlertDialog.Builder(this)
                                         .setTitle("发送按键")
                                         .setView(container)
                                         .setNegativeButton("取消", null)
                                         .create();
    list.setOnItemClickListener((parent, view, position, id) -> {
      Integer key = keys.get(adapter.getItem(position));
      if (key != null)
        sendKey(key);
      dialog.dismiss();
    });
    search.addTextChangedListener(new android.text.TextWatcher() {
      public void beforeTextChanged(CharSequence text, int start, int count, int after) {}
      public void onTextChanged(CharSequence text, int start, int before, int count) {
        adapter.getFilter().filter(text);
      }
      public void afterTextChanged(android.text.Editable text) {}
    });
    dialog.show();
  }
  private final Runnable updateStatistics = new Runnable() {
    @Override
    public void run() {
      if (!statisticsVisible || isFinishing())
        return;
      session.statistics(text -> {
        if (statisticsVisible)
          statistics.setText(text);
      });
      chromeHandler.postDelayed(this, 1000);
    }
  };
  private void setFullscreen(boolean enabled) {
    fullscreen = enabled;
    chrome.fullscreen.setText(enabled ? "退出全屏" : "全屏");
    if (Build.VERSION.SDK_INT >= 30) {
      android.view.WindowInsetsController controller = getWindow().getInsetsController();
      if (controller != null) {
        controller.setSystemBarsBehavior(
            android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        int bars = android.view.WindowInsets.Type.statusBars()
            | android.view.WindowInsets.Type.navigationBars();
        if (enabled)
          controller.hide(bars);
        else
          controller.show(bars);
      }
      chrome.root.requestApplyInsets();
      return;
    }
    getWindow().getDecorView().setSystemUiVisibility(enabled
            ? View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            : View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
  }
  @Override
  public void onBackPressed() {
    if (!handleViewerBack())
      super.onBackPressed();
  }

  private boolean handlesViewerBack() {
    return chrome != null && (chrome.isOpen() || sessionRunning());
  }

  private boolean handleViewerBack() {
    if (!handlesViewerBack())
      return false;
    if (chrome.isOpen()) {
      chrome.close();
    } else {
      // Opening through ViewerChrome also releases local keys and pointer capture.
      chrome.open();
    }
    return true;
  }

  private void updateViewerBack() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU)
      return;
    // ViewerChrome closes the toolbar as part of projecting a stopped session.
    // With no viewer Back action, leave Android's default navigation enabled.
    if (resumed && handlesViewerBack()) {
      if (viewerBack == null) {
        viewerBack = new ViewerBackApi33(this, () -> {
          if (resumed)
            handleViewerBack();
        });
      }
    } else if (viewerBack != null) {
      viewerBack.unregister();
      viewerBack = null;
    }
  }

  // Isolate framework callback types from API 21-32.
  @android.annotation.TargetApi(Build.VERSION_CODES.TIRAMISU)
  private static final class ViewerBackApi33 {
    private final OnBackInvokedDispatcher dispatcher;
    private final OnBackInvokedCallback callback;

    ViewerBackApi33(Activity activity, Runnable onBack) {
      dispatcher = activity.getOnBackInvokedDispatcher();
      callback = onBack::run;
      dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
    }

    void unregister() {
      dispatcher.unregisterOnBackInvokedCallback(callback);
    }
  }
  private int dp(int value) {
    return (int) (value * getResources().getDisplayMetrics().density + .5f);
  }
  private boolean acquireAudioFocus() {
    if (!resumed || audio == null || !sessionRunning())
      return false;
    if (audioFocusOwner != null && audioFocusOwner.granted)
      return true;
    // Replacing a system request does not grant or revoke microphone consent.
    // In particular, a current explicit permission request must remain valid.
    abandonAudioFocusOwner();
    long generation = audioFocusGeneration;
    AudioFocusOwner owner = new AudioFocusOwner(generation,
        change -> runOnUiThread(() -> handleAudioFocusChange(generation, change)), chromeHandler);
    audioFocusOwner = owner;
    int result = owner.acquire(audio);
    if (audioFocusOwner != owner)
      return false;
    if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
      releaseAudioFocus();
      return false;
    }
    owner.granted = true;
    session.audioFocus(true);
    return true;
  }
  private void abandonAudioFocusOwner() {
    AudioFocusOwner previous = audioFocusOwner;
    audioFocusOwner = null;
    ++audioFocusGeneration;
    // Invalidate before abandon: callbacks already queued by Android still
    // belong to the previous request even after a new connection starts.
    if (previous != null && audio != null)
      previous.release(audio);
  }
  private void releaseAudioFocus() {
    abandonAudioFocusOwner();
    pendingMicrophoneRequest = null;
    if (session != null)
      session.audioFocus(false);
  }
  private void handleAudioFocusChange(long generation, int change) {
    AudioFocusOwner owner = audioFocusOwner;
    if (owner == null || owner.generation != generation || !sessionRunning())
      return;
    if (change == AudioManager.AUDIOFOCUS_LOSS)
      releaseAudioFocus();
    else if (change != AudioManager.AUDIOFOCUS_GAIN || resumed) {
      owner.granted = change == AudioManager.AUDIOFOCUS_GAIN;
      if (change != AudioManager.AUDIOFOCUS_GAIN)
        pendingMicrophoneRequest = null;
      session.audioFocus(owner.granted);
    }
  }
  private static final class AudioFocusOwner {
    final long generation;
    final AudioManager.OnAudioFocusChangeListener listener;
    final AudioFocusApi26 modern;
    boolean granted;
    AudioFocusOwner(long generation, AudioManager.OnAudioFocusChangeListener listener,
        android.os.Handler handler) {
      this.generation = generation;
      this.listener = listener;
      modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
          ? new AudioFocusApi26(listener, handler)
          : null;
    }
    int acquire(AudioManager manager) {
      return modern != null ? modern.acquire(manager)
                            : manager.requestAudioFocus(
                                  listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
    }
    void release(AudioManager manager) {
      if (modern != null)
        modern.release(manager);
      else
        manager.abandonAudioFocus(listener);
    }
  }
  // Isolate newer framework types so API 21-25 never load AudioFocusRequest.
  @android.annotation.TargetApi(Build.VERSION_CODES.O)
  private static final class AudioFocusApi26 {
    private final AudioFocusRequest request;
    AudioFocusApi26(AudioManager.OnAudioFocusChangeListener listener, android.os.Handler handler) {
      request = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(AndroidAudioRenderer.createAudioAttributes(false))
                    .setAcceptsDelayedFocusGain(false)
                    .setWillPauseWhenDucked(true)
                    .setOnAudioFocusChangeListener(listener, handler)
                    .build();
    }
    int acquire(AudioManager manager) {
      return manager.requestAudioFocus(request);
    }
    void release(AudioManager manager) {
      manager.abandonAudioFocusRequest(request);
    }
  }
  private void fitVideo() {
    if (frameWidth <= 0 || frameHeight <= 0 || mediaArea == null || mediaArea.getWidth() == 0
        || mediaArea.getHeight() == 0)
      return;
    double scale = Math.min(
        (double) mediaArea.getWidth() / frameWidth, (double) mediaArea.getHeight() / frameHeight);
    video.setLayoutParams(new FrameLayout.LayoutParams(Math.max(1, (int) (frameWidth * scale)),
        Math.max(1, (int) (frameHeight * scale)), Gravity.CENTER));
  }
  private TextView label(String text, int size, int color) {
    TextView view = new TextView(this);
    view.setText(text);
    view.setTextSize(size);
    view.setTextColor(color);
    view.setGravity(Gravity.CENTER_VERTICAL);
    return view;
  }
}
