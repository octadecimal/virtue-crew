package com.virtuecrew.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.NotificationParams;
import com.google.firebase.messaging.RemoteMessage;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

public class NativeMessagingService extends FirebaseMessagingService {
    @Override
    public void handleIntent(Intent intent) {
        String action = intent.getAction();
        if ("com.google.android.c2dm.intent.RECEIVE".equals(action) || ACTION_DIRECT_BOOT_REMOTE_INTENT.equals(action)) {
            var extras = intent.getExtras();
            // Firebase displays background notification payloads before onMessageReceived.
            if (extras != null && NotificationParams.isNotification(extras)) return;
        }
        super.handleIntent(intent);
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        var data = message.getData();
        String tag = data.get("tag");
        if (tag == null || tag.trim().isEmpty() || tag.length() > 128 || message.getNotification() != null) return;
        long expiresAt;
        try {
            expiresAt = Long.parseLong(data.get("expiresAt"));
        } catch (NumberFormatException error) {
            return;
        }
        var payload = new NativeNotificationPayload(new NativeNotificationPayload.Binding(
            data.get("bindingId"), data.get("memberId"), expiresAt), data.get("url"));
        synchronized (NativeNotificationStore.class) {
            long now = System.currentTimeMillis();
            var binding = NativeNotificationStore.binding(this);
            var manager = NativeNotificationStore.manager(this);
            if (!payload.matches(binding, now) || !manager.areNotificationsEnabled()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                var channel = new NotificationChannel(NativeNotificationStore.CHANNEL, getString(R.string.notification_channel),
                    NotificationManager.IMPORTANCE_DEFAULT);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                manager.createNotificationChannel(channel);
            }

            String tapId = UUID.nameUUIDFromBytes((binding.id + ":" + tag).getBytes(StandardCharsets.UTF_8)).toString();
            var intent = new Intent(this, MainActivity.class)
                .setData(new Uri.Builder().scheme("virtue-crew-notification").authority("tap").appendPath(tapId).build())
                .putExtra(NativeNotificationStore.TAP_EXTRA, NativeNotificationStore.tap(payload));
            var tap = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            var notification = new NotificationCompat.Builder(this, NativeNotificationStore.CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(getString(R.string.notification_body))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setTimeoutAfter(Math.min(expiresAt, binding.expiresAt) - now)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build();
            manager.notify(tag, 0, notification);
        }
    }
}