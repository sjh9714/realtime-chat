package com.realtime.chat.config;

import io.micrometer.core.instrument.Counter;
import java.util.HashMap;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.config.TopicBuilder;
import org.springframework.kafka.core.ConsumerFactory;
import org.springframework.kafka.core.DefaultKafkaConsumerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ContainerProperties;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.kafka.support.serializer.JsonDeserializer;
import org.springframework.util.backoff.FixedBackOff;

@Slf4j
@Configuration
@org.springframework.context.annotation.Profile("!service")
public class KafkaConfig {

  public static final String MESSAGES_TOPIC = "chat.messages";
  public static final String READ_RECEIPTS_TOPIC = "chat.read-receipts";
  public static final String MESSAGES_DLT = "chat.messages.dlt";
  public static final String READ_RECEIPTS_DLT = "chat.read-receipts.dlt";

  @Value("${spring.kafka.bootstrap-servers}")
  private String bootstrapServers;

  @Value("${chat.kafka.retry-backoff-ms:1000}")
  private long retryBackoffMs;

  @Value("${chat.kafka.retry-attempts:3}")
  private long retryAttempts;

  // 토픽 생성
  @Bean
  public NewTopic messagesTopic() {
    return TopicBuilder.name(MESSAGES_TOPIC).partitions(6).replicas(1).build();
  }

  @Bean
  public NewTopic readReceiptsTopic() {
    return TopicBuilder.name(READ_RECEIPTS_TOPIC).partitions(3).replicas(1).build();
  }

  @Bean
  public NewTopic messagesDltTopic() {
    return TopicBuilder.name(MESSAGES_DLT).partitions(1).replicas(1).build();
  }

  @Bean
  public NewTopic readReceiptsDltTopic() {
    return TopicBuilder.name(READ_RECEIPTS_DLT).partitions(1).replicas(1).build();
  }

  // Consumer 공통 설정: manual commit
  private Map<String, Object> consumerConfigs(String groupId) {
    Map<String, Object> props = new HashMap<>();
    props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
    props.put(ConsumerConfig.GROUP_ID_CONFIG, groupId);
    props.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class);
    props.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, JsonDeserializer.class);
    props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, false);
    props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
    props.put(ConsumerConfig.ISOLATION_LEVEL_CONFIG, "read_committed");
    props.put(JsonDeserializer.TRUSTED_PACKAGES, "com.realtime.chat.event");
    return props;
  }

  // DLT Recoverer: 재시도 실패 시 원본 토픽 + ".dlt" 토픽으로 전송
  private DeadLetterPublishingRecoverer deadLetterRecoverer(
      KafkaTemplate<String, Object> kafkaTemplate, Counter dltRoutedCounter) {
    return new DeadLetterPublishingRecoverer(
        kafkaTemplate,
        (ConsumerRecord<?, ?> record, Exception ex) -> {
          dltRoutedCounter.increment();
          log.error(
              "DLT 전송: topic={}, partition={}, offset={}, error={}",
              record.topic(),
              record.partition(),
              record.offset(),
              ex.getMessage());
          return new org.apache.kafka.common.TopicPartition(
              record.topic() + ".dlt", record.partition() % 1);
        });
  }

  // DB 저장용 Consumer (Group 1)
  @Bean
  public ConcurrentKafkaListenerContainerFactory<String, Object> persistenceListenerFactory(
      KafkaTemplate<String, Object> kafkaTemplate,
      @Qualifier("dltRoutedCounter") Counter dltRoutedCounter) {
    return createListenerFactory("chat-persistence", kafkaTemplate, dltRoutedCounter);
  }

  /*
   * 안내봇용 Consumer.
   *
   * 저장 컨슈머에 끼워 넣지 않고 **자기 그룹으로 따로 붙는다.** 두 가지 이유다.
   *  - 봇에서 예외가 나도 저장·브로드캐스트 경로가 흔들리지 않는다.
   *    같은 리스너 안에 두면 봇의 실패가 Kafka 재전달을 부른다.
   *  - 인스턴스가 2대여도 같은 그룹이라 한 대만 처리한다. 두 번 답하지 않는다.
   */
  @Bean
  public ConcurrentKafkaListenerContainerFactory<String, Object> chatBotListenerFactory(
      KafkaTemplate<String, Object> kafkaTemplate,
      @Qualifier("dltRoutedCounter") Counter dltRoutedCounter) {
    return createListenerFactory("chat-bot", kafkaTemplate, dltRoutedCounter);
  }

  // 읽음 처리용 Consumer
  @Bean
  public ConcurrentKafkaListenerContainerFactory<String, Object> readReceiptListenerFactory(
      KafkaTemplate<String, Object> kafkaTemplate,
      @Qualifier("dltRoutedCounter") Counter dltRoutedCounter) {
    return createListenerFactory("chat-read-receipt", kafkaTemplate, dltRoutedCounter);
  }

  private ConcurrentKafkaListenerContainerFactory<String, Object> createListenerFactory(
      String groupId, KafkaTemplate<String, Object> kafkaTemplate, Counter dltRoutedCounter) {
    ConsumerFactory<String, Object> consumerFactory =
        new DefaultKafkaConsumerFactory<>(consumerConfigs(groupId));

    ConcurrentKafkaListenerContainerFactory<String, Object> factory =
        new ConcurrentKafkaListenerContainerFactory<>();
    factory.setConsumerFactory(consumerFactory);
    factory.getContainerProperties().setAckMode(ContainerProperties.AckMode.MANUAL);

    // 3회 재시도 후 DLT로 격리
    DefaultErrorHandler errorHandler =
        new DefaultErrorHandler(
            deadLetterRecoverer(kafkaTemplate, dltRoutedCounter),
            new FixedBackOff(retryBackoffMs, retryAttempts));
    factory.setCommonErrorHandler(errorHandler);

    return factory;
  }
}
