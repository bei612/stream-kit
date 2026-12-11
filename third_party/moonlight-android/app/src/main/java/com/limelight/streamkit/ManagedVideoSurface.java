package com.limelight.streamkit;

import android.content.Context;
import android.os.SystemClock;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import org.webrtc.EglBase;
import org.webrtc.GlRectDrawer;
import org.webrtc.RendererCommon;
import org.webrtc.SurfaceEglRenderer;
import org.webrtc.VideoFrame;
import org.webrtc.VideoFrameDrawer;

/** Reports completed EGL buffer swaps for startup tracing and ongoing playback recovery. */
final class ManagedVideoSurface extends SurfaceView {
  interface ResolutionListener {
    void changed(int rotatedWidth, int rotatedHeight);
  }

  interface SwapListener {
    void swapped(ConnectionTrace.Attempt attempt, long epoch, long time);
  }

  private final SurfaceEglRenderer renderer;
  private int frameWidth, frameHeight;
  private int surfaceWidth, surfaceHeight;

  ManagedVideoSurface(Context context, EglBase.Context egl, ResolutionListener resolution,
      SwapListener listener) {
    super(context);
    PresentationDrawer drawer = new PresentationDrawer();
    renderer = new SurfaceEglRenderer("ManagedVideo", drawer);
    renderer.addRenderListener(ignored -> {
      TracedFrame frame = drawer.drawn;
      drawer.drawn = null;
      if (frame == null)
        return;
      long now = SystemClock.elapsedRealtime();
      frame.playback.presented(now);
      if (frame.attempt != null && frame.attempt.swapReported.compareAndSet(false, true))
        listener.swapped(frame.attempt, frame.epoch, now);
    });
    renderer.init(egl, new RendererCommon.RendererEvents() {
      @Override
      public void onFirstFrameRendered() {}

      @Override
      public void onFrameResolutionChanged(int width, int height, int rotation) {
        post(() -> {
          frameWidth = rotation % 180 == 0 ? width : height;
          frameHeight = rotation % 180 == 0 ? height : width;
          sizeSurface();
          resolution.changed(frameWidth, frameHeight);
        });
      }
    }, EglBase.CONFIG_PLAIN, new GlRectDrawer());
    getHolder().addCallback(renderer);
    getHolder().addCallback(new SurfaceHolder.Callback() {
      @Override public void surfaceCreated(SurfaceHolder holder) {
        surfaceWidth = surfaceHeight = 0;
        sizeSurface();
      }
      @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}
      @Override public void surfaceDestroyed(SurfaceHolder holder) {}
    });
  }

  void frame(VideoFrame frame, SessionContinuity.VideoPresentation playback, ConnectionTrace.Attempt attempt, long epoch) {
    // The renderer retains the buffer while it queues the frame, as it does for
    // ordinary frames. The wrapper borrows the decoder callback's reference.
    renderer.onFrame(new TracedFrame(frame, playback, attempt, epoch));
  }

  @Override
  protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
    super.onSizeChanged(width, height, oldWidth, oldHeight);
    if (width > 0 && height > 0) renderer.setLayoutAspectRatio((float) width / height);
    sizeSurface();
  }

  private void sizeSurface() {
    if (frameWidth <= 0 || frameHeight <= 0 || getWidth() <= 0 || getHeight() <= 0) return;
    double scale = Math.min(1, Math.min((double) getWidth() / frameWidth, (double) getHeight() / frameHeight));
    int width = Math.max(1, (int) (frameWidth * scale));
    int height = Math.max(1, (int) (frameHeight * scale));
    if (width == surfaceWidth && height == surfaceHeight) return;
    surfaceWidth = width;
    surfaceHeight = height;
    getHolder().setFixedSize(width, height);
  }

  void clearImage() { renderer.clearImage(); }
  void release() { renderer.release(); }

  private static final class TracedFrame extends VideoFrame {
    final SessionContinuity.VideoPresentation playback;
    final ConnectionTrace.Attempt attempt;
    final long epoch;

    TracedFrame(VideoFrame frame, SessionContinuity.VideoPresentation playback, ConnectionTrace.Attempt attempt, long epoch) {
      super(frame.getBuffer(), frame.getRotation(), frame.getTimestampNs());
      this.playback = playback;
      this.attempt = attempt;
      this.epoch = epoch;
    }
  }

  private static final class PresentationDrawer extends VideoFrameDrawer {
    TracedFrame drawn;

    @Override
    public void drawFrame(VideoFrame frame, RendererCommon.GlDrawer drawer,
        android.graphics.Matrix matrix, int x, int y, int width, int height) {
      super.drawFrame(frame, drawer, matrix, x, y, width, height);
      drawn = frame instanceof TracedFrame ? (TracedFrame) frame : null;
    }
  }
}
