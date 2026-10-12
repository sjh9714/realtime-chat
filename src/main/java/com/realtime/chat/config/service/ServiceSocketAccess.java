package com.realtime.chat.config.service;

import com.realtime.chat.repository.ChatRoomMemberRepository;
import com.realtime.chat.service.group.MembershipChanged;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Profile;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.*;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.stomp.*;
import org.springframework.messaging.support.ExecutorChannelInterceptor;
import org.springframework.messaging.support.MessageHeaderAccessor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.socket.*;
import org.springframework.web.socket.messaging.SessionConnectEvent;

import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/** Service mode is a single application. Session maps contain only this JVM's open sockets. */
@Component
@Profile("service")
@RequiredArgsConstructor
@Slf4j
public class ServiceSocketAccess {
  private final ChatRoomMemberRepository members;
  private final Map<String, WebSocketSession> sockets = new ConcurrentHashMap<>();
  private final Map<String, Long> users = new ConcurrentHashMap<>();
  private static final Pattern ROOM = Pattern.compile("^/topic/room\\.(\\d+)(?:\\.presence)?$");
  private static final Set<String> USER_QUEUES = Set.of("/user/queue/messages/ack", "/user/queue/messages/persisted", "/user/queue/messages/error", "/user/queue/errors");

  public void opened(WebSocketSession session) { sockets.put(session.getId(), session); }
  public void closed(String id) { sockets.remove(id); users.remove(id); }
  public boolean online(Long userId) { return users.containsValue(userId); }

  @EventListener
  public void connected(SessionConnectEvent event) {
    var headers = StompHeaderAccessor.wrap(event.getMessage());
    if (headers.getUser() != null) users.put(headers.getSessionId(), Long.valueOf(headers.getUser().getName()));
    log.debug("Service socket authenticated: session={}, known={}", headers.getSessionId(), users.containsKey(headers.getSessionId()));
  }

  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void removed(MembershipChanged event) {
    // Close every current session so stale subscriptions on other tabs cannot remain active.
    // Reconnect remains possible, but the DB membership check rejects the removed room.
    users.forEach((sessionId, userId) -> {
      if (userId.equals(event.removedUserId())) {
        var socket = sockets.get(sessionId);
        if (socket != null) try { socket.close(new CloseStatus(1008, "Membership changed")); }
        catch (IOException e) { log.warn("Failed to close revoked socket: {}", sessionId); }
      }
    });
  }

  public void authorizeInbound(Message<?> message) {
    var h = MessageHeaderAccessor.getAccessor(message, StompHeaderAccessor.class);
    if (h == null) return;
    var command = h.getCommand();
    if (command != StompCommand.SUBSCRIBE && command != StompCommand.SEND) return;
    if (h.getUser() == null) throw new AccessDeniedException("로그인이 필요합니다.");
    String destination = h.getDestination();
    if (command == StompCommand.SEND) {
      if (!Set.of("/app/chat.send", "/app/presence.heartbeat").contains(destination == null ? "" : destination)) throw new AccessDeniedException("허용되지 않은 전송 경로입니다.");
      return;
    }
    var match = ROOM.matcher(destination == null ? "" : destination);
    if (match.matches()) {
      if (!members.existsByChatRoomIdAndUserId(Long.valueOf(match.group(1)), Long.valueOf(h.getUser().getName()))) throw new AccessDeniedException("대화방에 참여하지 않았습니다.");
    } else if (!USER_QUEUES.contains(destination)) throw new AccessDeniedException("허용되지 않은 구독 경로입니다.");
  }

  public ExecutorChannelInterceptor outbound() {
    return new ExecutorChannelInterceptor() {
      @Override public Message<?> beforeHandle(Message<?> message, MessageChannel channel, MessageHandler handler) {
        String destination = SimpMessageHeaderAccessor.getDestination(message.getHeaders());
        var match = ROOM.matcher(destination == null ? "" : destination);
        if (!match.matches()) return message;
        Long user = users.get(SimpMessageHeaderAccessor.getSessionId(message.getHeaders()));
        log.debug("Service outbound membership check: destination={}, session={}, user={}", destination, SimpMessageHeaderAccessor.getSessionId(message.getHeaders()), user);
        return user != null && members.existsByChatRoomIdAndUserId(Long.valueOf(match.group(1)), user) ? message : null;
      }
    };
  }
}
