package com.realtime.chat.service.group;

import com.realtime.chat.domain.ChatRoom;
import com.realtime.chat.domain.RoomType;
import java.time.LocalDateTime;
import java.util.List;

public record GroupRoomView(Long id, String name, RoomType type, Long createdBy, Long ownerId,
                            LocalDateTime createdAt, List<Member> members) {
  public record Member(Long userId, String nickname, int unreadCount) {}
  public static GroupRoomView from(ChatRoom room) {
    return new GroupRoomView(room.getId(), room.getName(), room.getType(), room.getCreatedBy().getId(),
        room.getOwner() == null ? room.getCreatedBy().getId() : room.getOwner().getId(), room.getCreatedAt(),
        room.getMembers().stream().map(m -> new Member(m.getUser().getId(), m.getUser().getNickname(), m.getUnreadCount())).toList());
  }
}
