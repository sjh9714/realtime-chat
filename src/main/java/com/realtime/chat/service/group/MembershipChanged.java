package com.realtime.chat.service.group;

/** A removed user's sessions are disconnected only after the database transaction commits. */
public record MembershipChanged(Long roomId, Long removedUserId) {}
