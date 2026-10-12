package com.realtime.chat.service.group;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Profile;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

@Component
@Profile("service")
@RequiredArgsConstructor
@Slf4j
public class LocalMessageDelivery {
  private final SimpMessagingTemplate messaging;

  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void saved(SavedMessage event) {
    log.debug("Service committed message broadcast: {}", event.message().getId());
    try { messaging.convertAndSend("/topic/room." + event.message().getRoomId(), event.message()); }
    catch (RuntimeException e) {
      // The database has committed. A publication failure must not be reported as a save failure.
      // Clients recover from the history endpoint on reconnect, focus and periodic sync.
      log.warn("Room publication failed after commit: roomId={}, messageId={}", event.message().getRoomId(), event.message().getId(), e);
    }
  }
}
