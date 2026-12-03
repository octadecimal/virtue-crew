package com.virtuecrew.app;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.os.BadParcelableException;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(name = "NativeNotifications", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class NativeNotificationsPlugin extends Plugin {
    private Bundle pendingTap;

    @PluginMethod
    public void permission(PluginCall call) {
        var manager = NativeNotificationStore.manager(getContext());
        var channel = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? manager.getNotificationChannel(NativeNotificationStore.CHANNEL) : null;
        var permission = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            ? PermissionState.GRANTED : getPermissionState("notifications");
        boolean blocked = channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE;
        String state = permission.toString();
        if (blocked || (permission == PermissionState.GRANTED && !manager.areNotificationsEnabled())) state = "denied";
        call.resolve(new JSObject().put("state", state));
    }

    @PluginMethod
    public void askPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            var permission = getPermissionState("notifications");
            if (permission == PermissionState.PROMPT || permission == PermissionState.PROMPT_WITH_RATIONALE) {
                requestPermissionForAlias("notifications", call, "permissionResult");
                return;
            }
        }
        permission(call);
    }

    @PermissionCallback
    private void permissionResult(PluginCall call) {
        permission(call);
    }

    @PluginMethod
    public void token(PluginCall call) {
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (task.isSuccessful()) call.resolve(new JSObject().put("token", task.getResult()));
            else call.reject("This device could not register for Android notifications. Try again.");
        });
    }

    @PluginMethod
    public void getBinding(PluginCall call) {
        var binding = NativeNotificationStore.binding(getContext());
        call.resolve(binding == null ? new JSObject() : NativeNotificationStore.json(binding));
    }

    @PluginMethod
    public void saveBinding(PluginCall call) {
        var binding = new NativeNotificationPayload.Binding(
            call.getString("bindingId"), call.getString("memberId"), call.getLong("expiresAt", 0L));
        if (!binding.validAt(System.currentTimeMillis()) || !NativeNotificationStore.save(getContext(), binding)) {
            call.reject("This device could not save its Android notifications registration.");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        synchronized (NativeNotificationStore.class) {
            pendingTap = null;
            getActivity().getIntent().removeExtra(NativeNotificationStore.TAP_EXTRA);
            if (!NativeNotificationStore.clear(getContext())) {
                call.reject("This device could not clear its Android notifications registration.");
                return;
            }
        }
        call.resolve();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        synchronized (NativeNotificationStore.class) {
            var tap = NativeNotificationStore.readTap(tapExtras(intent));
            if (tap == null || !tap.matches(NativeNotificationStore.binding(getContext()), System.currentTimeMillis())) return;
            pendingTap = NativeNotificationStore.tap(tap);
            intent.removeExtra(NativeNotificationStore.TAP_EXTRA);
            getActivity().getIntent().removeExtra(NativeNotificationStore.TAP_EXTRA);
        }
        notifyListeners("tap", new JSObject());
    }

    private static Bundle tapExtras(Intent intent) {
        try {
            return intent.getBundleExtra(NativeNotificationStore.TAP_EXTRA);
        } catch (BadParcelableException invalidIntent) {
            return null;
        }
    }

    @PluginMethod
    public void consumeTap(PluginCall call) {
        synchronized (NativeNotificationStore.class) {
            Intent launch = getActivity().getIntent();
            var tap = NativeNotificationStore.readTap(pendingTap == null
                ? tapExtras(launch) : pendingTap);
            pendingTap = null;
            launch.removeExtra(NativeNotificationStore.TAP_EXTRA);
            call.resolve(tap != null && tap.matches(NativeNotificationStore.binding(getContext()), System.currentTimeMillis())
                ? NativeNotificationStore.json(tap.binding).put("url", tap.url) : new JSObject());
        }
    }
}