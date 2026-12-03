package com.virtuecrew.app;

import static org.junit.Assert.assertEquals;

import android.content.Intent;
import android.content.pm.PackageManager;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.google.firebase.messaging.RemoteMessage;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class NativeMessagingServiceTest {
    @Test
    public void blocksBothNotificationFormatsBeforeFirebaseDispatch() {
        var service = new NativeMessagingService() {
            @Override
            public void onMessageReceived(RemoteMessage message) {
                throw new AssertionError("Notification payload reached Firebase message dispatch.");
            }
        };

        for (String action : new String[] {"com.google.android.c2dm.intent.RECEIVE", NativeMessagingService.ACTION_DIRECT_BOOT_REMOTE_INTENT}) {
            for (String marker : new String[] {"gcm.n.e", "gcm.notification.e"}) {
                service.handleIntent(new Intent(action).putExtra(marker, "1").putExtra("url", "/chat"));
            }
        }
        service.onDestroy();
    }

    @Test
    public void preservesFirebaseTokenCallbacks() {
        var received = new String[1];
        var service = new NativeMessagingService() {
            @Override
            public void onNewToken(String token) {
                received[0] = token;
            }
        };
        service.handleIntent(new Intent("com.google.firebase.messaging.NEW_TOKEN")
            .putExtra("token", "test").putExtra("gcm.n.e", "1"));
        assertEquals("test", received[0]);
        service.onDestroy();
    }

    @Test
    public void disablesDisplayDelegationAndFallbackService() throws PackageManager.NameNotFoundException {
        var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        var manager = context.getPackageManager();
        var info = manager.getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
        assertEquals(false, info.metaData.getBoolean("firebase_messaging_notification_delegation_enabled", true));

        var services = manager.queryIntentServices(new Intent("com.google.firebase.MESSAGING_EVENT").setPackage(context.getPackageName()), 0);
        assertEquals(1, services.size());
        assertEquals(NativeMessagingService.class.getName(), services.get(0).serviceInfo.name);
    }
}