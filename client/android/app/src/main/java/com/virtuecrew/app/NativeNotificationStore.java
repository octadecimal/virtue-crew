package com.virtuecrew.app;

import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Bundle;
import com.getcapacitor.JSObject;
import com.google.firebase.messaging.FirebaseMessaging;

final class NativeNotificationStore {
    static final String TAP_EXTRA = "com.virtuecrew.app.NOTIFICATION_TAP";
    static final String CHANNEL = "crew-updates";
    private static final String ID = "bindingId";
    private static final String MEMBER = "memberId";
    private static final String EXPIRY = "expiresAt";
    private static final String URL = "url";

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("native-notifications", Context.MODE_PRIVATE);
    }

    static synchronized NativeNotificationPayload.Binding binding(Context context) {
        SharedPreferences prefs = preferences(context);
        String id = prefs.getString(ID, null);
        return id == null ? null : new NativeNotificationPayload.Binding(id, prefs.getString(MEMBER, null), prefs.getLong(EXPIRY, 0L));
    }

    static synchronized boolean save(Context context, NativeNotificationPayload.Binding next) {
        if (!next.sameSession(binding(context))) manager(context).cancelAll();
        boolean saved = preferences(context).edit().putString(ID, next.id).putString(MEMBER, next.memberId)
            .putLong(EXPIRY, next.expiresAt).commit();
        if (saved) FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        return saved;
    }

    static synchronized boolean clear(Context context) {
        boolean cleared = preferences(context).edit().clear().commit();
        manager(context).cancelAll();
        FirebaseMessaging.getInstance().setAutoInitEnabled(false);
        return cleared;
    }

    static NotificationManager manager(Context context) {
        return context.getSystemService(NotificationManager.class);
    }

    static Bundle tap(NativeNotificationPayload payload) {
        Bundle extras = new Bundle();
        extras.putString(ID, payload.binding.id);
        extras.putString(MEMBER, payload.binding.memberId);
        extras.putLong(EXPIRY, payload.binding.expiresAt);
        extras.putString(URL, payload.url);
        return extras;
    }

    static NativeNotificationPayload readTap(Bundle extras) {
        if (extras == null) return null;
        return new NativeNotificationPayload(new NativeNotificationPayload.Binding(
            extras.getString(ID), extras.getString(MEMBER), extras.getLong(EXPIRY)), extras.getString(URL));
    }

    static JSObject json(NativeNotificationPayload.Binding binding) {
        return new JSObject().put(ID, binding.id).put(MEMBER, binding.memberId).put(EXPIRY, binding.expiresAt);
    }
}