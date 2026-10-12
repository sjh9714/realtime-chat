package com.realtime.chat.controller;

import com.realtime.chat.common.BusinessException;
import com.realtime.chat.config.service.ServiceSocketAccess;
import com.realtime.chat.dto.*;
import com.realtime.chat.repository.ChatRoomMemberRepository;
import com.realtime.chat.service.group.*;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.messaging.handler.annotation.*;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.security.Principal;
import java.time.LocalDateTime;
import java.util.*;

@RestController
@Profile("service")
@RequiredArgsConstructor
@Slf4j
public class GroupSocketController {
  private final GroupMessageService messages;
  private final SimpMessagingTemplate messaging;
  private final ServiceSocketAccess access;
  private final ChatRoomMemberRepository members;

  @MessageMapping("/chat.send")
  public void send(@Valid @Payload SendMessageRequest request, Principal principal) {
    try {
      MessageResponse saved = messages.send(Long.valueOf(principal.getName()), request.getRoomId(), request);
      messaging.convertAndSendToUser(principal.getName(), "/queue/messages/persisted", new MessagePersistedResponse(saved.getClientMessageId(), saved.getMessageKey(), saved.getId(), saved.getRoomId(), MessagePublishStatus.PERSISTED, saved.getCreatedAt()));
    } catch (BusinessException e) {
      failure(principal, request, "FAILED", e.getStatus().name(), e.getMessage());
    } catch (org.springframework.dao.DataIntegrityViolationException e) {
      failure(principal, request, "FAILED", "CONFLICT", "동일한 전송 식별값이 다른 요청에 사용되었습니다.");
    } catch (RuntimeException e) {
      log.warn("Message result uncertain: roomId={}, clientMessageId={}", request.getRoomId(), request.getClientMessageId(), e);
      failure(principal, request, "UNKNOWN", "SAVE_UNKNOWN", "저장 여부를 확인한 뒤 같은 요청으로 다시 시도해주세요.");
    }
  }

  private void failure(Principal principal, SendMessageRequest request, String status, String code, String reason) {
    Map<String, Object> response = new HashMap<>();
    response.put("clientMessageId", request.getClientMessageId()); response.put("roomId", request.getRoomId());
    response.put("status", status); response.put("code", code); response.put("reason", reason); response.put("failedAt", LocalDateTime.now());
    messaging.convertAndSendToUser(principal.getName(), "/queue/messages/error", response);
  }

  @MessageMapping("/presence.heartbeat") public void heartbeat() { /* STOMP connection presence is maintained locally. */ }

  @GetMapping("/api/rooms/{id}/members/online")
  public List<Long> online(@AuthenticationPrincipal Long user, @PathVariable Long id) {
    if (!members.existsByChatRoomIdAndUserId(id, user)) throw new BusinessException(HttpStatus.FORBIDDEN, "참여 중인 구성원만 조회할 수 있습니다.");
    return members.findUserIdsByRoomId(id).stream().filter(access::online).toList();
  }
}
