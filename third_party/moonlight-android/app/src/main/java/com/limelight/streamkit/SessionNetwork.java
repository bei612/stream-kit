package com.limelight.streamkit;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.Handler;
import android.os.SystemClock;
import android.util.Log;
import java.net.InetAddress;
import java.util.HashSet;
import java.util.Objects;
import java.util.Set;

/** One registration per viewing session. All link decisions run on the session handler. */
final class SessionNetwork implements AutoCloseable {
  interface Listener {
    void changed(boolean available, long observedAt);
  }

  private static final String TAG = "StreamKitSession";
  private final ConnectivityManager manager;
  private final Handler main;
  private final State<Network> state;
  private boolean registered;

  SessionNetwork(Context context, Handler main, Listener listener) {
    manager = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
    this.main = main;
    state = new State<>(listener);
  }

  void start() {
    if (registered) return;
    if (manager == null) {
      Log.w(TAG, "No connectivity service, relying on transport and frame health");
      return;
    }
    try {
      if (Build.VERSION.SDK_INT >= 24)
        manager.registerDefaultNetworkCallback(callback);
      else
        manager.registerNetworkCallback(new NetworkRequest.Builder()
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(), callback);
    } catch (RuntimeException error) {
      // Registration can fail at the per-UID callback limit. Keep media monitoring live.
      Log.w(TAG, "Cannot monitor the default network", error);
      return;
    }
    registered = true;
    snapshot(SystemClock.elapsedRealtime());
  }

  @Override public void close() {
    if (!registered) return;
    registered = false;
    manager.unregisterNetworkCallback(callback);
  }

  private final ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
    @Override public void onAvailable(Network network) {
      long at = SystemClock.elapsedRealtime();
      main.post(() -> {
        if (!registered) return;
        // Android O+ follows onAvailable with link properties. Don't query them
        // synchronously from the callback or accept addresses from the old link.
        if (Build.VERSION.SDK_INT >= 26) state.select(network);
        else snapshot(at);
      });
    }

    @Override public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
      long at = SystemClock.elapsedRealtime();
      main.post(() -> {
        if (!registered) return;
        if (Build.VERSION.SDK_INT >= 26) state.properties(network, signature(properties), at);
        else snapshot(at);
      });
    }

    @Override public void onLost(Network network) {
      long at = SystemClock.elapsedRealtime();
      main.post(() -> {
        if (!registered) return;
        if (Build.VERSION.SDK_INT >= 24) state.lost(network, at);
        else snapshot(at);
      });
    }
  };

  // API 21–23 reports non-default networks as well. API 24–25 need not send
  // initial link properties. Resolve the actual default after callback dispatch.
  private void snapshot(long at) {
    Network current = activeNetwork();
    state.select(current);
    state.properties(current, current == null ? null : signature(manager.getLinkProperties(current)), at);
  }

  @SuppressWarnings("deprecation")
  private Network activeNetwork() {
    if (Build.VERSION.SDK_INT >= 23) return manager.getActiveNetwork();
    NetworkInfo active = manager.getActiveNetworkInfo();
    if (active != null && active.isConnected()) {
      for (Network candidate : manager.getAllNetworks()) {
        NetworkInfo info = manager.getNetworkInfo(candidate);
        if (info != null && info.isConnected() && info.getType() == active.getType()) return candidate;
      }
    }
    return null;
  }

  // Ignore ordering, address lifetimes and unrelated link metadata. A LAN
  // route suffices even when Android cannot validate public internet access.
  private static Set<Object> signature(LinkProperties properties) {
    if (properties == null || properties.getRoutes().isEmpty()) return null;
    Set<Object> signature = new HashSet<>();
    for (LinkAddress entry : properties.getLinkAddresses()) {
      InetAddress address = entry.getAddress();
      if (!address.isAnyLocalAddress() && !address.isLoopbackAddress() && !address.isLinkLocalAddress())
        signature.add(address.getHostAddress() + "/" + entry.getPrefixLength());
    }
    if (signature.isEmpty()) return null;
    signature.addAll(properties.getRoutes());
    return signature;
  }

  static final class State<T> {
    private final Listener listener;
    private T selected, ready;
    private Set<?> link;
    private boolean initialized;

    State(Listener listener) {
      this.listener = listener;
    }

    void select(T network) {
      selected = network;
    }

    void properties(T network, Set<?> signature, long at) {
      if (!Objects.equals(selected, network)) return;
      T next = signature == null ? null : network;
      if (initialized && Objects.equals(next, ready) && Objects.equals(signature, link)) return;
      boolean notify = initialized || next == null;
      initialized = true;
      ready = next;
      link = signature;
      if (notify) listener.changed(ready != null, at);
    }

    void lost(T network, long at) {
      if (!network.equals(selected)) return;
      select(null);
      properties(null, null, at);
    }
  }
}
