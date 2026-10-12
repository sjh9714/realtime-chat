package com.realtime.chat.service.group;

import com.realtime.chat.common.BusinessException;
import com.realtime.chat.domain.*;
import com.realtime.chat.dto.*;
import com.realtime.chat.repository.*;
import com.realtime.chat.service.MessageService;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

@Service
@Profile("service")
@RequiredArgsConstructor
@Transactional
public class GroupMessageService {
  private final GroupService groups;
  private final MessageRepository messages;
  private final UserRepository users;
  private final ChatRoomMemberRepository members;
  private final MessageService history;
  private final ApplicationEventPublisher events;

  public MessageResponse send(Long userId, Long roomId, SendMessageRequest request) {
    if (request.getClientMessageId() == null || !roomId.equals(request.getRoomId())) throw new BusinessException(HttpStatus.BAD_REQUEST, "방과 전송 요청 식별값을 확인해주세요.");
    if (request.getType() != MessageType.TEXT) throw new BusinessException(HttpStatus.BAD_REQUEST, "이번 버전에서는 텍스트 메시지만 지원합니다.");
    // Allocate the message ID only after locking the room. The next writer cannot allocate
    // an ID until this transaction commits or rolls back, so forward history cursors are safe.
    ChatRoom room = groups.memberRoom(userId, roomId, true);
    var previous = messages.findBySenderIdAndClientMessageId(userId, request.getClientMessageId());
    if (previous.isPresent()) {
      Message old = previous.get();
      if (!old.getChatRoom().getId().equals(roomId) || !old.getContent().equals(request.getContent()) || old.getType() != request.getType()) {
        throw new BusinessException(HttpStatus.CONFLICT, "같은 전송 식별값을 다른 방이나 내용에 사용할 수 없습니다.");
      }
      return MessageResponse.from(old);
    }
    User sender = users.findById(userId).orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND, "사용자를 찾을 수 없습니다."));
    Message saved = messages.saveAndFlush(new Message(UUID.randomUUID(), request.getClientMessageId(), room, sender, request.getContent(), request.getType()));
    members.incrementUnreadCountForOtherMembers(roomId, userId);
    MessageResponse response = MessageResponse.from(saved);
    events.publishEvent(new SavedMessage(response));
    return response;
  }

  public MessageResponse status(Long userId, Long roomId, UUID key) {
    groups.memberRoom(userId, roomId, false);
    return messages.findBySenderIdAndClientMessageId(userId, key).filter(m -> m.getChatRoom().getId().equals(roomId))
        .map(MessageResponse::from).orElseThrow(() -> new BusinessException(HttpStatus.NOT_FOUND, "아직 저장된 메시지를 찾지 못했습니다. 같은 식별값으로 다시 보낼 수 있습니다."));
  }

  public MessagePageResponse history(Long userId, Long roomId, Long cursor, int size) {
    groups.memberRoom(userId, roomId, false);
    if (size < 1 || size > 100 || (cursor != null && cursor < 1)) throw new BusinessException(HttpStatus.BAD_REQUEST, "조회 크기는 1~100이며 커서는 양수여야 합니다.");
    return history.getMessages(userId, roomId, cursor, size);
  }

  public MessageSyncResponse sync(Long userId, Long roomId, Long after, Integer limit) {
    groups.memberRoom(userId, roomId, false);
    return history.syncMessages(userId, roomId, after, limit);
  }

  public void read(Long userId, Long roomId, Long messageId) {
    groups.memberRoom(userId, roomId, true);
    if (messageId == null || messages.findByIdAndChatRoomId(messageId, roomId).isEmpty()) throw new BusinessException(HttpStatus.BAD_REQUEST, "해당 대화방의 메시지가 아닙니다.");
    ChatRoomMember member = members.findByChatRoomIdAndUserId(roomId, userId).orElseThrow();
    if (member.getLastReadMessageId() == null || messageId > member.getLastReadMessageId()) {
      member.updateLastReadMessageId(messageId);
      member.updateUnreadCount((int) messages.countByChatRoomIdAndSenderIdNotAndIdGreaterThan(roomId, userId, messageId));
    }
  }
}
