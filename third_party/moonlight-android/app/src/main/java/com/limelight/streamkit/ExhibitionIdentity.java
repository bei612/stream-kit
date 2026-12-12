package com.limelight.streamkit;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import okhttp3.Connection;
import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.Response;

/** Derive a different device credential for each authenticated workstation key.
 * The installation key never leaves Android Keystore. Derive on the actual join
 * connection so a DNS change or TLS key replacement cannot expose the old proof. */
final class ExhibitionIdentity implements Interceptor {
    private static final String ALIAS = "streamkit.exhibition-device.v1";

    @Override public Response intercept(Chain chain) throws IOException {
        Request request = chain.request();
        Connection connection = chain.connection();
        if (Build.VERSION.SDK_INT < 23 || !request.url().isHttps() ||
                !(request.url().encodedPath().equals("/api/v1/client-sessions/join") ||
                  request.url().encodedPath().equals("/api/v1/watch/rejoin")) ||
                connection == null || connection.handshake() == null) {
            return chain.proceed(request);
        }
        byte[] serverKey = connection.handshake().peerCertificates().get(0).getPublicKey().getEncoded();
        try {
            String credential = Base64.encodeToString(derive(serverKey),
                    Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            return chain.proceed(request.newBuilder().header("X-StreamKit-Device", credential).build());
        } catch (GeneralSecurityException error) {
            throw new IOException("Android device credential unavailable", error);
        }
    }

    private static synchronized byte[] derive(byte[] serverKey) throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (!keys.containsAlias(ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN).build());
            generator.generateKey();
        }
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(keys.getKey(ALIAS, null));
        return mac.doFinal(serverKey);
    }
}
