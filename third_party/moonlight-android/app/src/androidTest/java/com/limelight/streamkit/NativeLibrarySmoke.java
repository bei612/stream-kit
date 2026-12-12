package com.limelight.streamkit;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnectionFactory;

/** Separate test APK: exercise the minified release's JNI ABI without recording audio. */
public final class NativeLibrarySmoke extends Instrumentation {
    private boolean localExit;
    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        localExit = arguments != null && "true".equals(arguments.getString("local_exit"));
        start();
    }
    @Override public void onStart() {
        Bundle result = new Bundle();
        PeerConnectionFactory factory = null;
        int code = Activity.RESULT_CANCELED;
        try {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions
                    .builder(getTargetContext()).createInitializationOptions());
            factory = PeerConnectionFactory.builder().createPeerConnectionFactory();
            if (factory.getRtpReceiverCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO).codecs.isEmpty()) {
                throw new IllegalStateException("No native audio codec capabilities");
            }
            if (localExit) {
                checkLocalExit();
                result.putString("stream_kit_local_exit", "passed");
            }
            result.putString("stream_kit_native_smoke", "passed");
            code = Activity.RESULT_OK;
        } catch (Throwable error) {
            result.putString("stream_kit_native_smoke", "failed");
            result.putString("failure_class", error.getClass().getName());
            result.putString("failure_message", error.getMessage());
        } finally { if (factory != null) factory.dispose(); }
        finish(code, result);
    }

    /** Exercise installed listeners without starting a server or changing a viewing link. */
    private void checkLocalExit() {
        Intent intent = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .setClassName(getTargetContext().getPackageName(), "com.limelight.streamkit.ManagedActivity")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        Activity activity = startActivitySync(intent);
        try {
            runOnMainSync(() -> {
                if (!activity.isTaskRoot()) throw new AssertionError("Expected standalone viewer task");
                View root = activity.getWindow().getDecorView();
                if (!click(root, "取消连接") || activity.isFinishing())
                    throw new AssertionError("Connection cancellation must keep the viewer open");
                if (!click(root, "仅退出本设备") || !activity.isFinishing())
                    throw new AssertionError("Explicit local exit must finish the viewer");
            });
            waitForIdleSync();
        } finally {
            if (!activity.isFinishing()) runOnMainSync(activity::finishAndRemoveTask);
        }
    }

    private static boolean click(View view, String text) {
        if (view instanceof Button && text.contentEquals(((Button) view).getText()))
            return view.performClick();
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++)
                if (click(group.getChildAt(i), text)) return true;
        }
        return false;
    }
}
