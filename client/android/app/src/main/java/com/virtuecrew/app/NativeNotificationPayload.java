package com.virtuecrew.app;

import java.util.regex.Pattern;

final class NativeNotificationPayload {
    private static final Pattern ROUTE = Pattern.compile("/(?:chat(?:/announcements|/dm/[1-9][0-9]*)?|meetups(?:/(?:anyone-free/)?[1-9][0-9]*)?|crew/my-reminders)");
    private static final Pattern UUID = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private static final Pattern MEMBER_ID = Pattern.compile("[1-9][0-9]*");

    static final class Binding {
        final String id;
        final String memberId;
        final long expiresAt;

        Binding(String id, String memberId, long expiresAt) {
            this.id = id;
            this.memberId = memberId;
            this.expiresAt = expiresAt;
        }

        boolean validAt(long now) {
            return id != null && UUID.matcher(id).matches() && memberId != null && MEMBER_ID.matcher(memberId).matches()
                && expiresAt > now;
        }

        boolean sameSession(Binding other) {
            return other != null && id.equals(other.id) && memberId.equals(other.memberId);
        }
    }

    final Binding binding;
    final String url;

    NativeNotificationPayload(Binding binding, String url) {
        this.binding = binding;
        this.url = url;
    }

    boolean matches(Binding current, long now) {
        return binding.validAt(now) && binding.sameSession(current) && current.expiresAt > now
            && url != null && ROUTE.matcher(url).matches();
    }
}
