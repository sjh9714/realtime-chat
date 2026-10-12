package com.realtime.chat.producer;

import com.realtime.chat.config.KafkaConfig;
import com.realtime.chat.event.ChatMessageEvent;
import com.realtime.chat.event.ReadReceiptEvent;
import java.util.concurrent.CompletableFuture;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.support.SendResult;
import org.springframework.stereotype.Component;

@Slf4j
@Component
@RequiredArgsConstructor
@org.springframework.context.annotation.Profile("!service")
public class ChatMessageProducer {

  private final KafkaTemplate<String, Object> kafkaTemplate;

  // partition key = roomId로 같은 방 메시지의 순서 보장
  public CompletableFuture<SendResult<String, Object>> sendMessage(ChatMessageEvent event) {
    String key = String.valueOf(event.getRoomId());
    CompletableFuture<SendResult<String, Object>> future =
        kafkaTemplate.send(KafkaConfig.MESSAGES_TOPIC, key, event);
    future.whenComplete(
        (result, ex) -> {
          if (ex != null) {
            log.error(
                "메시지 발행 실패: roomId={}, messageKey={}",
                event.getRoomId(),
                event.getMessageKey(),
                ex);
          } else {
            log.debug(
                "메시지 발행 성공: roomId={}, messageKey={}, partition={}, offset={}",
                event.getRoomId(),
                event.getMessageKey(),
                result.getRecordMetadata().partition(),
                result.getRecordMetadata().offset());
          }
        });
    return future;
  }

  public void sendReadReceipt(ReadReceiptEvent event) {
    String key = String.valueOf(event.getRoomId());
    kafkaTemplate
        .send(KafkaConfig.READ_RECEIPTS_TOPIC, key, event)
        .whenComplete(
            (result, ex) -> {
              if (ex != null) {
                log.error(
                    "읽음 처리 발행 실패: roomId={}, userId={}", event.getRoomId(), event.getUserId(), ex);
              }
            });
  }
}
