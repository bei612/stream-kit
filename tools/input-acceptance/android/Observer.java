package io.github.bei612.streamkit.inputobserver;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.KeyguardManager;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.graphics.Rect;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

/** External testOnly observer/control. No product instrumentation or network access. */
public final class Observer extends Instrumentation {
    private static final String CLIENT = "io.github.bei612.streamkit";
    private static final java.util.regex.Pattern AUDIO_STATS = java.util.regex.Pattern.compile("^音频 · 接收 ([0-9]+) 包$");
    private static final java.util.regex.Pattern VIDEO_STATS = java.util.regex.Pattern.compile("^视频 · 接收 ([0-9]+) 包 · 解码 ([0-9]+) 帧 · [0-9]+(?:\\.[0-9]+)? FPS$");
    private static final String NUMBER = "[0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?";
    private static final java.util.regex.Pattern AUDIO_FORMAT = java.util.regex.Pattern.compile("^音频编码 · ([A-Za-z][A-Za-z0-9_-]{0,31}|不可用) · 时钟 ([0-9]+ Hz|不可用) · 声道 ([0-9]+|不可用)$");
    private static final java.util.regex.Pattern AUDIO_QUALITY = java.util.regex.Pattern.compile("^音频样本 · 接收 ([0-9]+|不可用) · 补偿样本 ([0-9]+|不可用) · 累计时长 (" + NUMBER + " s|不可用) · 累计能量 (" + NUMBER + "|不可用)$");
    private boolean twoFingerRequested;
    private int contactHoldMs;
    private String expectedTouchRole;
    private String role = "other";
    private String state = "unknown";
    private String rootKind = "no_root";
    private String foreground = "none";
    private final Rect window = new Rect();
    private int visited;
    private boolean diagnosticsRequested, playoutControlRequested, volumeCalibrationRequested,
            microphoneRequested, microphoneControlRequested, denyRequested, microphoneOff,
            bookmarkRequested, bookmarkVisible, toolbarVisible, toolbarHandleVisible, statisticsVisible;
    private String playback = "unknown", sound = "unknown";
    private long audioPackets = -1, videoPackets = -1, videoFrames = -1;
    private String audioCodec;
    private long audioClock = -1, audioChannels = -1, receivedSamples = -1, compensatedSamples = -1;
    private double sampleDuration = -1, totalEnergy = -1;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        diagnosticsRequested = arguments != null && "diagnostics".equals(arguments.getString("action"));
        playoutControlRequested = arguments != null && "playout-control".equals(arguments.getString("action"));
        volumeCalibrationRequested = arguments != null && "calibrate-volume".equals(arguments.getString("action"));
        microphoneRequested = arguments != null && "enable-microphone".equals(arguments.getString("action"));
        microphoneControlRequested = arguments != null && "microphone-control".equals(arguments.getString("action"));
        denyRequested = arguments != null && "deny-microphone".equals(arguments.getString("action"));
        bookmarkRequested = arguments != null && "open-bookmark".equals(arguments.getString("action"));
        twoFingerRequested = arguments != null && "two-finger".equals(arguments.getString("action"));
        if (twoFingerRequested) {
            try { contactHoldMs = Integer.parseInt(arguments.getString("hold_ms", "450")); }
            catch (NumberFormatException ignored) { contactHoldMs = -1; }
            expectedTouchRole = arguments.getString("expected_role", "controller");
        }
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            if (twoFingerRequested) {
                snapshot();
                if (!("controller".equals(expectedTouchRole) || "viewer".equals(expectedTouchRole))
                        || contactHoldMs < 100 || contactHoldMs > 10000
                        || !"client".equals(rootKind) || !expectedTouchRole.equals(role)
                        || toolbarVisible || window.isEmpty()) {
                    result.putString("two_finger", "foreground_role_or_arguments_invalid");
                    finish(Activity.RESULT_CANCELED, result);
                    return;
                }
                boolean injected = twoFinger(new Rect(window));
                result.putString("two_finger", injected ? "sequence_injected" : "injection_failed");
                result.putString("role_at_start", role);
                result.putInt("hold_ms", contactHoldMs);
                finish(injected ? Activity.RESULT_OK : Activity.RESULT_CANCELED, result);
                return;
            }
            if (volumeCalibrationRequested) {
                result = calibrateVolume();
                finish(Activity.RESULT_OK, result);
                return;
            }
            if (playoutControlRequested) {
                result = playoutControl();
                finish("complete".equals(result.getString("tone_result"))
                        ? Activity.RESULT_OK : Activity.RESULT_CANCELED, result);
                return;
            }
            if (microphoneControlRequested) {
                result = MicrophoneCaptureActivity.measure(this);
                finish(Activity.RESULT_OK, result);
                return;
            }
            if (diagnosticsRequested) {
                result = statistics();
                result.putString("snapshot", "complete");
                finish(Activity.RESULT_OK, result);
                return;
            }
            if (microphoneRequested) {
                result.putString("microphone_action", enableMicrophone());
                finish(Activity.RESULT_OK, result);
                return;
            }
            if (denyRequested) {
                result.putString("mic_denial", denyMicrophone());
                result.putString("mic_denial_client_root", rootKind);
                result.putString("mic_denial_toolbar_handle", String.valueOf(toolbarHandleVisible));
                result.putString("mic_denial_toolbar_panel", String.valueOf(toolbarVisible));
                finish(Activity.RESULT_OK, result);
                return;
            }
            if (bookmarkRequested) {
                result.putString("bookmark_action", String.valueOf(openBookmark()));
                finish(Activity.RESULT_OK, result);
                return;
            }
            // A streaming UI need not become globally idle. Observe its current
            // accessibility tree through the public instrumentation API instead.
            snapshot();
            // New releases collapse their ordinary toolbar during playback.
            // Open it as a user would, read the visible role, then restore it.
            boolean opened = "other".equals(role) && clickDescription("打开串流工具栏");
            if (opened) {
                try {
                    for (int attempt = 0; attempt < 10 && "other".equals(role); attempt++) {
                        android.os.SystemClock.sleep(50);
                        snapshot();
                    }
                } finally { closeToolbar(); }
            }
            // A queued accessibility click is not proof that the panel closed.
            // An open panel intentionally owns keyboard input in the product.
            // Re-observe a client root before handing control back to adb input.
            boolean toolbarClosed = closeToolbar();
            result.putString("role", role);
            result.putString("state", state);
            result.putString("root", rootKind);
            result.putString("foreground", foreground);
            result.putString("toolbar_opened", String.valueOf(opened));
            result.putString("toolbar_closed", String.valueOf(toolbarClosed));
            result.putString("window", window.left + "," + window.top + "," + window.right + "," + window.bottom);
            result.putString("snapshot", "complete");
            finish(Activity.RESULT_OK, result);
        } catch (RuntimeException error) {
            // No UI text, intents, durable links or stack messages are exported.
            result.putString("snapshot", "failed");
            result.putString("error_type", error.getClass().getSimpleName());
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    // Explicit fixture preparation on the disposable emulator only. AudioManager
    // supplies this test APK's real package attribution; no shell/root identity,
    // hidden Binder calls, AppOps changes or fixed-volume/safety-policy overrides.
    // The caller independently polls the observed stream volume before playback.
    private Bundle calibrateVolume() {
        if (!"ranchu".equals(android.os.Build.HARDWARE)
                && !"goldfish".equals(android.os.Build.HARDWARE))
            throw new IllegalStateException("Emulator fixture required");
        AudioManager audio = (AudioManager) getTargetContext().getSystemService(android.content.Context.AUDIO_SERVICE);
        if (audio == null || audio.isVolumeFixed()) throw new IllegalStateException("Adjustable audio required");
        Bundle result = new Bundle();
        int before = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
        int maximum = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
        if (maximum <= 0 || before < 0 || before > maximum) throw new IllegalStateException("Invalid music volume range");
        result.putInt("volume_before", before);
        result.putInt("volume_maximum", maximum);
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, maximum, 0);
        result.putInt("volume_after", audio.getStreamVolume(AudioManager.STREAM_MUSIC));
        result.putString("volume_set", "submitted");
        return result;
    }

    // A real public STREAM_MUSIC source, independent of the product and JavaADM.
    // It can test AudioFlinger -> HAL -> QEMU -> PulseAudio, not JavaADM.write().
    // The CI caller must run it before product admission, on an idle owned AVD.
    // No focus request, system volume/route mutation, recording or PCM injection.
    private Bundle playoutControl() {
        final int durationMs = 6000;
        Bundle result = new Bundle();
        result.putString("tone_result", "failed");
        result.putString("tone_stopped", "false");
        result.putString("tone_released", "false");
        ToneGenerator tone = null;
        try {
            tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 100);
            if (!tone.startTone(ToneGenerator.TONE_DTMF_1, durationMs)) {
                result.putString("error_type", "tone_start_rejected");
                return result;
            }
            Bundle started = new Bundle();
            started.putString("tone_started", "true");
            started.putInt("tone_duration_ms", durationMs);
            started.putInt("tone_stream", AudioManager.STREAM_MUSIC);
            started.putInt("tone_volume_percent", 100);
            started.putInt("tone_process_id", android.os.Process.myPid());
            started.putLong("tone_started_elapsed_ms", android.os.SystemClock.elapsedRealtime());
            started.putInt("tone_session_id", tone.getAudioSessionId());
            started.putInt("tone_low_hz", 697);
            started.putInt("tone_high_hz", 1209);
            sendStatus(1, started);
            android.os.SystemClock.sleep(durationMs);
            result.putString("tone_result", "complete");
        } catch (RuntimeException error) {
            result.putString("error_type", "tone_runtime_failed");
        } finally {
            if (tone != null) {
                try {
                    tone.stopTone();
                    result.putString("tone_stopped", "true");
                } catch (RuntimeException error) {
                    result.putString("tone_result", "failed");
                    result.putString("error_type", "tone_stop_failed");
                }
                try {
                    tone.release();
                    result.putString("tone_released", "true");
                } catch (RuntimeException error) {
                    result.putString("tone_result", "failed");
                    result.putString("error_type", "tone_release_failed");
                }
            }
            result.putLong("tone_finished_elapsed_ms", android.os.SystemClock.elapsedRealtime());
        }
        return result;
    }

    /** Sends touchscreen MotionEvents through Android's public test API. Verify delivery in the target app. */
    private boolean twoFinger(Rect bounds) {
        long start = SystemClock.uptimeMillis();
        int count = 0;
        try {
            if (!injectContact(bounds, start, MotionEvent.ACTION_DOWN, 1, false)) return false;
            count = 1;
            SystemClock.sleep(60);
            if (!injectContact(bounds, start, MotionEvent.ACTION_POINTER_DOWN |
                    (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 2, false)) return false;
            count = 2;
            SystemClock.sleep(60);
            if (!injectContact(bounds, start, MotionEvent.ACTION_MOVE, 2, true)) return false;
            SystemClock.sleep(contactHoldMs);
            if (!injectContact(bounds, start, MotionEvent.ACTION_POINTER_UP |
                    (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 2, true)) return false;
            count = 1;
            if (!injectContact(bounds, start, MotionEvent.ACTION_UP, 1, true)) return false;
            count = 0;
            return true;
        } finally {
            if (count > 0) injectContact(bounds, start, MotionEvent.ACTION_CANCEL, count, true);
        }
    }

    private boolean injectContact(Rect bounds, long start, int action, int count, boolean moved) {
        AccessibilityNodeInfo active = getUiAutomation().getRootInActiveWindow();
        if (active == null) return false;
        try {
            if (!CLIENT.contentEquals(String.valueOf(active.getPackageName()))) return false;
        } finally { active.recycle(); }
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
        for (int slot = 0; slot < count; slot++) {
            MotionEvent.PointerProperties property = new MotionEvent.PointerProperties();
            property.id = slot == 0 ? 3 : 8;
            property.toolType = MotionEvent.TOOL_TYPE_FINGER;
            properties[slot] = property;
            MotionEvent.PointerCoords point = new MotionEvent.PointerCoords();
            float offset = moved ? .18f : .12f;
            point.x = bounds.left + bounds.width() * (.5f + (slot == 0 ? -offset : offset));
            point.y = bounds.top + bounds.height() * (slot == 0 ? .45f : .55f);
            point.pressure = 1f;
            point.size = .05f;
            coords[slot] = point;
        }
        MotionEvent event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, count,
                properties, coords, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        try { return getUiAutomation().injectInputEvent(event, true); }
        finally { event.recycle(); }
    }

    private void snapshot() {
        role = "other";
        state = "unknown";
        rootKind = "no_root";
        foreground = "none";
        bookmarkVisible = false;
        microphoneOff = false;
        toolbarVisible = false;
        toolbarHandleVisible = false;
        statisticsVisible = false;
        playback = "unknown";
        sound = "unknown";
        audioPackets = videoPackets = videoFrames = -1;
        audioCodec = null;
        audioClock = audioChannels = receivedSamples = compensatedSamples = -1;
        sampleDuration = totalEnergy = -1;
        window.setEmpty();
        AccessibilityNodeInfo root = getUiAutomation().getRootInActiveWindow();
        if (root == null) return;
        try {
            String packageName = String.valueOf(root.getPackageName());
            foreground = classifyForeground(packageName);
            rootKind = "other_app";
            if (!CLIENT.equals(packageName)) return;
            rootKind = "client";
            visited = 0;
            root.getBoundsInScreen(window);
            inspect(root, 0);
        } finally { root.recycle(); }
    }

    private String classifyForeground(String packageName) {
        if (CLIENT.equals(packageName)) return "client";
        KeyguardManager keyguard = getTargetContext().getSystemService(KeyguardManager.class);
        if (keyguard != null && keyguard.isKeyguardLocked()) return "keyguard";
        switch (packageName) {
            case "com.android.systemui": return "system_ui";
            case "com.google.android.permissioncontroller":
            case "com.android.permissioncontroller": return "permission_controller";
            case "com.google.android.apps.nexuslauncher":
            case "com.android.launcher3": return "launcher";
            default: return "other";
        }
    }

    private boolean clickDescription(String description) {
        AccessibilityNodeInfo root = getUiAutomation().getRootInActiveWindow();
        if (root == null) return false;
        try {
            if (!CLIENT.contentEquals(String.valueOf(root.getPackageName()))) return false;
            visited = 0;
            return clickDescription(root, description, 0);
        } finally { root.recycle(); }
    }

    private boolean clickDescription(AccessibilityNodeInfo node, String description, int depth) {
        if (++visited > 512 || depth > 32) throw new IllegalStateException();
        if (node.isVisibleToUser() && node.isEnabled() && node.isClickable()
                && (description.contentEquals(String.valueOf(node.getContentDescription())) || description.contentEquals(String.valueOf(node.getText()))))
            return node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        for (int index = 0; index < node.getChildCount(); index++) {
            AccessibilityNodeInfo child = node.getChild(index);
            if (child == null) continue;
            try { if (clickDescription(child, description, depth + 1)) return true; }
            finally { child.recycle(); }
        }
        return false;
    }

    private void inspect(AccessibilityNodeInfo node, int depth) {
        if (++visited > 512 || depth > 32) throw new IllegalStateException();
        int children = node.getChildCount();
        if (node.isVisibleToUser()) {
            String text = String.valueOf(node.getText());
            if (node.isEnabled() && "麦克风已关闭".equals(text)) microphoneOff = true;
            if (android.os.Build.VERSION.SDK_INT >= 26 && node.isEditable()
                    && String.valueOf(node.getHintText()).startsWith("当前应用 · ")) bookmarkVisible = true;
            if ("收起工具栏".contentEquals(String.valueOf(node.getContentDescription()))) toolbarVisible = true;
            if ("打开串流工具栏".contentEquals(String.valueOf(node.getContentDescription()))) toolbarHandleVisible = true;
            if ("声音已开启".equals(text)) sound = "on";
            if ("声音已关闭".equals(text)) sound = "off";
            if ("已连接 · 控制中".equals(text)) role = "controller";
            if ("已连接 · 观看中".equals(text)) role = "viewer";
            if ("控制者".equals(text)) role = "controller";
            if ("仅观看".equals(text)) role = "viewer";
            String classified = classifyState(text);
            if (classified != null) state = classified;
            for (String line : text.split("\n")) {
                java.util.regex.Matcher audio = AUDIO_STATS.matcher(line);
                java.util.regex.Matcher video = VIDEO_STATS.matcher(line);
                java.util.regex.Matcher format = AUDIO_FORMAT.matcher(line);
                java.util.regex.Matcher quality = AUDIO_QUALITY.matcher(line);
                if (audio.matches()) { statisticsVisible = true; audioPackets = Math.max(0, audioPackets) + Long.parseLong(audio.group(1)); }
                if (video.matches()) { statisticsVisible = true; videoPackets = Math.max(0, videoPackets) + Long.parseLong(video.group(1)); videoFrames = Math.max(0, videoFrames) + Long.parseLong(video.group(2)); }
                if (format.matches()) {
                    if (!"不可用".equals(format.group(1))) audioCodec = format.group(1);
                    if (!"不可用".equals(format.group(2))) audioClock = Long.parseLong(format.group(2).replace(" Hz", ""));
                    if (!"不可用".equals(format.group(3))) audioChannels = Long.parseLong(format.group(3));
                }
                if (quality.matches()) {
                    if (!"不可用".equals(quality.group(1))) receivedSamples = Long.parseLong(quality.group(1));
                    if (!"不可用".equals(quality.group(2))) compensatedSamples = Long.parseLong(quality.group(2));
                    if (!"不可用".equals(quality.group(3))) sampleDuration = Double.parseDouble(quality.group(3).replace(" s", ""));
                    if (!"不可用".equals(quality.group(4))) totalEnergy = Double.parseDouble(quality.group(4));
                }
                if ("播放 · 正在播放".equals(line)) { statisticsVisible = true; playback = "playing"; }
                if ("播放 · 已暂停".equals(line)) { statisticsVisible = true; playback = "paused"; }
                if ("播放 · 等待播放".equals(line)) { statisticsVisible = true; playback = "waiting"; }
                if ("播放 · 播放失败".equals(line)) { statisticsVisible = true; playback = "failed"; }
                if ("尚未连接".equals(line) || "等待媒体数据".equals(line)) statisticsVisible = true;
            }
        }
        for (int index = 0; index < children; index++) {
            AccessibilityNodeInfo child = node.getChild(index);
            if (child == null) continue;
            try { inspect(child, depth + 1); } finally { child.recycle(); }
        }
    }

    private boolean openToolbar() {
        long deadline = android.os.SystemClock.elapsedRealtime() + 2000;
        boolean requested = false;
        do {
            snapshot();
            if ("client".equals(rootKind)) {
                if (toolbarVisible) return true;
                if (!requested) requested = clickDescription("打开串流工具栏");
            }
            android.os.SystemClock.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return false;
    }

    private boolean closeToolbar() {
        long deadline = android.os.SystemClock.elapsedRealtime() + 2000;
        boolean requested = false;
        do {
            snapshot();
            if ("client".equals(rootKind)) {
                if (!toolbarVisible) return true;
                if (!requested) requested = clickDescription("收起工具栏");
            }
            android.os.SystemClock.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return false;
    }

    private String enableMicrophone() {
        if (!openToolbar()) return "client".equals(rootKind) ? "toolbar_unavailable" : "client_root_unavailable";
        long deadline = android.os.SystemClock.elapsedRealtime() + 3000;
        do {
            snapshot();
            if (toolbarVisible && "controller".equals(role) && clickDescription("麦克风已关闭"))
                return "clicked";
            android.os.SystemClock.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        if (!"client".equals(rootKind)) return "client_root_unavailable";
        if (!toolbarVisible) return "toolbar_unavailable";
        return "controller".equals(role) ? "microphone_button_unavailable" : "controller_role_unavailable";
    }

    private boolean openBookmark() {
        long deadline = android.os.SystemClock.elapsedRealtime() + 4000;
        do {
            snapshot();
            if (bookmarkVisible && clickDescription("连接应用")) return true;
            android.os.SystemClock.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return false;
    }

    private String denyMicrophone() {
        // Keep observing interactive windows through both sides of the system
        // permission transition. An active accessibility root can precede input focus.
        AccessibilityServiceInfo info = getUiAutomation().getServiceInfo();
        int originalFlags = info.flags;
        info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS | AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
        getUiAutomation().setServiceInfo(info);
        try {
            String open = enableMicrophone();
            if (!"clicked".equals(open)) return open;
            String decision = clickSystemDenial();
            if (!"clicked".equals(decision)) return decision;
            if (!awaitClientFocus()) return "client_focus_unavailable";
            try {
                if (!openToolbar()) return "client_return_unavailable";
                long deadline = android.os.SystemClock.elapsedRealtime() + 2000;
                do {
                    snapshot();
                    if ("client".equals(rootKind) && microphoneOff) return "denied";
                    android.os.SystemClock.sleep(50);
                } while (android.os.SystemClock.elapsedRealtime() < deadline);
                return "microphone_not_off";
            } finally { closeToolbar(); }
        } finally {
            info.flags = originalFlags;
            getUiAutomation().setServiceInfo(info);
        }
    }

    private boolean awaitClientFocus() {
        long deadline = android.os.SystemClock.elapsedRealtime() + 5000;
        do {
            java.util.List<AccessibilityWindowInfo> windows = getUiAutomation().getWindows();
            try {
                for (AccessibilityWindowInfo window : windows) {
                    if (!window.isFocused() || window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
                    AccessibilityNodeInfo root = window.getRoot();
                    if (root == null) continue;
                    try {
                        if (CLIENT.contentEquals(String.valueOf(root.getPackageName()))) return true;
                    } finally { root.recycle(); }
                }
            } finally { for (AccessibilityWindowInfo window : windows) window.recycle(); }
            android.os.SystemClock.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return false;
    }

    private String clickSystemDenial() {
        String[] packages = {"com.android.permissioncontroller", "com.google.android.permissioncontroller"};
        long deadline = android.os.SystemClock.elapsedRealtime() + 5000;
        boolean dialogSeen = false;
        do {
            AccessibilityNodeInfo active = getUiAutomation().getRootInActiveWindow();
            if (active != null) {
                try {
                    if (isPermissionController(active, packages)) {
                        dialogSeen = true;
                        if (clickDenial(active, packages)) return "clicked";
                    }
                } finally { active.recycle(); }
            }
            java.util.List<AccessibilityWindowInfo> windows = getUiAutomation().getWindows();
            try {
                for (AccessibilityWindowInfo window : windows) {
                    AccessibilityNodeInfo root = window.getRoot();
                    if (root == null) continue;
                    try {
                        if (!isPermissionController(root, packages)) continue;
                        dialogSeen = true;
                        if (clickDenial(root, packages)) return "clicked";
                    } finally { root.recycle(); }
                }
            } finally { for (AccessibilityWindowInfo window : windows) window.recycle(); }
            android.os.SystemClock.sleep(50);
        } while (android.os.SystemClock.elapsedRealtime() < deadline);
        return dialogSeen ? "system_denial_button_unavailable" : "system_dialog_unavailable";
    }

    private boolean isPermissionController(AccessibilityNodeInfo root, String[] packages) {
        String owner = String.valueOf(root.getPackageName());
        return owner.equals(packages[0]) || owner.equals(packages[1]);
    }

    private boolean clickDenial(AccessibilityNodeInfo root, String[] packages) {
        // A Google system image can use AOSP resource IDs in a Google-owned window.
        for (String namespace : packages) {
            if (clickResource(root, namespace + ":id/permission_deny_button")) return true;
        }
        return false;
    }

    private boolean clickResource(AccessibilityNodeInfo root, String resourceId) {
        java.util.List<AccessibilityNodeInfo> buttons = root.findAccessibilityNodeInfosByViewId(resourceId);
        try {
            for (AccessibilityNodeInfo button : buttons) {
                if (button.isVisibleToUser() && button.isEnabled()
                        && button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
            }
            return false;
        } finally { for (AccessibilityNodeInfo button : buttons) button.recycle(); }
    }

    private Bundle statistics() {
        Bundle result = new Bundle();
        boolean closeStatistics = false;
        result.putString("statistics_available", "false");
        result.putString("statistics_fresh", "false");
        result.putString("reason", "root_unavailable");
        try {
            long rootDeadline = android.os.SystemClock.elapsedRealtime() + 2000;
            do {
                snapshot();
                if ("client".equals(rootKind)) break;
                android.os.SystemClock.sleep(50);
            } while (android.os.SystemClock.elapsedRealtime() < rootDeadline);
            if (!"client".equals(rootKind)) return result;
            closeStatistics = statisticsVisible;
            if (!openToolbar()) { result.putString("reason", "toolbar_unavailable"); return result; }
            result.putString("sound", sound);
            if (!closeStatistics) {
                if (!clickDescription("统计信息")) { result.putString("reason", "statistics_button_unavailable"); return result; }
                closeStatistics = true;
            }
            long deadline = android.os.SystemClock.elapsedRealtime() + 2000;
            long initialAudio = -1, initialVideo = -1, initialFrames = -1, initialSamples = -1;
            boolean fresh = false;
            boolean audioFresh = false;
            boolean videoFresh = false;
            do {
                snapshot();
                if (android.os.SystemClock.elapsedRealtime() > deadline) break;
                if (!"unknown".equals(playback) && audioPackets >= 0 && videoPackets >= 0) {
                    if (initialAudio < 0) {
                        initialAudio = audioPackets;
                        initialVideo = videoPackets;
                        initialFrames = videoFrames;
                        initialSamples = receivedSamples;
                    } else {
                        audioFresh |= audioPackets > initialAudio;
                        videoFresh |= initialFrames >= 0 && videoFrames > initialFrames;
                        fresh |= audioFresh || videoFresh || videoPackets > initialVideo
                                || (initialSamples >= 0 && receivedSamples > initialSamples);
                        if (audioFresh && videoFresh) break;
                    }
                }
                android.os.SystemClock.sleep(50);
            } while (android.os.SystemClock.elapsedRealtime() < deadline);
            boolean available = !"unknown".equals(playback) && audioPackets >= 0 && videoPackets >= 0;
            result.putString("statistics_available", String.valueOf(available));
            result.putString("statistics_fresh", String.valueOf(fresh));
            result.putString("audio_fresh", String.valueOf(audioFresh));
            result.putString("video_fresh", String.valueOf(videoFresh));
            result.putString("reason", !available ? "statistics_not_ready" : fresh ? "complete" : "statistics_stale");
            result.putString("playback", playback);
            if (audioPackets >= 0) result.putLong("audio_packets", audioPackets);
            if (videoPackets >= 0) result.putLong("video_packets", videoPackets);
            if (videoFrames >= 0) result.putLong("video_frames", videoFrames);
            if (audioCodec != null) result.putString("codec_name", audioCodec);
            if (audioClock >= 0) result.putLong("clock_rate", audioClock);
            if (audioChannels >= 0) result.putLong("audio_channels", audioChannels);
            if (receivedSamples >= 0) result.putLong("total_samples_received", receivedSamples);
            if (compensatedSamples >= 0) result.putLong("concealed_samples", compensatedSamples);
            if (sampleDuration >= 0 && !Double.isInfinite(sampleDuration) && !Double.isNaN(sampleDuration)) result.putDouble("total_samples_duration", sampleDuration);
            if (totalEnergy >= 0 && !Double.isInfinite(totalEnergy) && !Double.isNaN(totalEnergy)) result.putDouble("total_audio_energy", totalEnergy);
        } finally {
            if (closeStatistics && openToolbar()) clickDescription("统计信息");
            clickDescription("收起工具栏");
            long deadline = android.os.SystemClock.elapsedRealtime() + 2000;
            do {
                snapshot();
                if (!statisticsVisible && !toolbarVisible) break;
                android.os.SystemClock.sleep(50);
            } while (android.os.SystemClock.elapsedRealtime() < deadline);
            result.putString("root", rootKind);
            result.putString("statistics_closed", String.valueOf("client".equals(rootKind) && !statisticsVisible));
            result.putString("toolbar_closed", String.valueOf("client".equals(rootKind) && !toolbarVisible));
        }
        return result;
    }

    // Exact literals only: never return arbitrary UI text, input contents,
    // saved-link hints, intents or a watching capability to the host runner.
    private static String classifyState(String text) {
        switch (text) {
            case "打开应用观看链接，连接云端画面": return "entry_ready";
            case "等待连接": return "waiting";
            case "正在启动应用…": return "starting";
            case "正在建立音视频连接…": return "connecting";
            case "连接中断，正在重新连接…": return "reconnecting";
            case "已连接 · 控制中":
            case "已连接 · 观看中": return "ready";
            case "音频输出不可用，请检查设备或声音设置后重新连接": return "audio_output_failed";
            case "无法初始化本机音视频设备": return "initialize_failed";
            case "无法进入应用，请检查链接或服务器状态": return "admission_failed";
            case "服务器权限状态异常，已停止连接":
            case "恢复连接时权限校验失败": return "authority_failed";
            case "连接授权已失效，请重新打开观看链接": return "link_expired";
            case "已断开连接": return "disconnected";
            case "观看链接格式不正确":
            case "请使用有效的 HTTPS 观看链接": return "link_invalid";
            case "已保存链接无法读取，请重新粘贴": return "bookmark_unreadable";
            default: return null;
        }
    }
}
