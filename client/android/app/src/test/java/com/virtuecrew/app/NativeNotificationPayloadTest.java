package com.virtuecrew.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class NativeNotificationPayloadTest {
    private final NativeNotificationPayload.Binding binding =
        new NativeNotificationPayload.Binding("e643eee6-b277-4e68-b0a7-e2e8ac09b184", "17", 4_000L);

    @Test
    public void acceptsOnlyCrewNotificationRoutes() {
        for (String route : new String[] {"/chat", "/chat/announcements", "/chat/dm/3", "/meetups", "/meetups/12",
            "/meetups/anyone-free/12", "/crew/my-reminders"}) {
            assertTrue(route, payload(binding.id, binding.memberId, 3_000L, route).matches(binding, 2_000L));
        }
        for (String route : new String[] {"/", "https://www.virtue-crew.com/chat", "//other.example/chat", "/chat/dm/0",
            "/chat/dm/02", "/chat/dm/-1", "/chat?redirect=/", "/chat#other", "/chat/../profile", "/meetups/%31", "/chat\n",
            "/chat/announcements/", "/chat/announcements/1", "/chat/announcements?open=1", "/chat/announcements#new",
            "/chat/%61nnouncements", "/chat/Announcements", "/meetups/anyone-free/new", "/meetups/anyone-free/01",
            "/crew/my-reminders/1", "/crew/my-reminders?peer=1"}) {
            assertFalse(route, payload(binding.id, binding.memberId, 3_000L, route).matches(binding, 2_000L));
        }
    }

    @Test
    public void checksBothBindingAndPayloadExpiryAndIdentity() {
        var valid = payload(binding.id, binding.memberId, 5_000L, "/crew/my-reminders");
        assertTrue(valid.matches(binding, 3_999L));
        assertFalse(valid.matches(binding, 4_000L));
        assertFalse(valid.matches(null, 2_000L));
        assertFalse(payload(binding.id, binding.memberId, 2_000L, "/chat").matches(binding, 2_000L));
        assertFalse(payload(binding.id, "18", 3_000L, "/chat").matches(binding, 2_000L));
        assertFalse(payload("old-binding", binding.memberId, 3_000L, "/chat").matches(binding, 2_000L));
    }

    private NativeNotificationPayload payload(String bindingId, String memberId, long expiresAt, String url) {
        return new NativeNotificationPayload(new NativeNotificationPayload.Binding(bindingId, memberId, expiresAt), url);
    }
}
