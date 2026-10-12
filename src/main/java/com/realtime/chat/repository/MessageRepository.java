package com.realtime.chat.repository;

import com.realtime.chat.domain.Message;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MessageRepository extends JpaRepository<Message, Long> {

  long countByChatRoomIdAndSenderIdNotAndIdGreaterThan(Long roomId, Long senderId, Long messageId);

  // 멱등성 체크: 동일 messageKey 존재 여부
  boolean existsByMessageKey(UUID messageKey);

  // 클라이언트 재시도 멱등성 체크: 동일 sender/clientMessageId 존재 여부
  boolean existsBySenderIdAndClientMessageId(Long senderId, UUID clientMessageId);

  // 멱등성 테스트: messageKey로 카운트
  long countByMessageKey(UUID messageKey);

  // 클라이언트 재시도 멱등성 테스트: sender/clientMessageId로 카운트
  long countBySenderIdAndClientMessageId(Long senderId, UUID clientMessageId);

  // messageKey로 메시지 조회
  Optional<Message> findByMessageKey(UUID messageKey);

  // 클라이언트 재시도 멱등성 처리: sender/clientMessageId로 기존 메시지 조회
  Optional<Message> findBySenderIdAndClientMessageId(Long senderId, UUID clientMessageId);

  long countByClientMessageId(UUID clientMessageId);

  // 읽음 처리 검증: 해당 room의 메시지인지 확인
  @Query(
      """
      SELECT m FROM Message m
      WHERE m.id = :id AND m.chatRoom.id = :roomId
      """)
  Optional<Message> findByIdAndChatRoomId(@Param("id") Long id, @Param("roomId") Long roomId);

  // 커서 기반 페이지네이션: cursor보다 작은 id의 메시지를 size+1개 조회 (hasMore 판단)
  @Query(
      """
      SELECT m FROM Message m
      JOIN FETCH m.sender
      WHERE m.chatRoom.id = :roomId AND m.id < :cursor
      ORDER BY m.id DESC
      LIMIT :limit
      """)
  List<Message> findByRoomIdWithCursor(
      @Param("roomId") Long roomId, @Param("cursor") Long cursor, @Param("limit") int limit);

  // 첫 페이지 조회 (cursor 없을 때)
  @Query(
      """
      SELECT m FROM Message m
      JOIN FETCH m.sender
      WHERE m.chatRoom.id = :roomId
      ORDER BY m.id DESC
      LIMIT :limit
      """)
  List<Message> findByRoomIdLatest(@Param("roomId") Long roomId, @Param("limit") int limit);

  // 재연결 동기화: 마지막 수신 메시지 이후 메시지를 오름차순으로 조회
  @Query(
      """
      SELECT m FROM Message m
      JOIN FETCH m.sender
      WHERE m.chatRoom.id = :roomId AND m.id > :afterMessageId
      ORDER BY m.id ASC
      LIMIT :limit
      """)
  List<Message> findByRoomIdAfterMessageId(
      @Param("roomId") Long roomId,
      @Param("afterMessageId") Long afterMessageId,
      @Param("limit") int limit);

  @Query(
      """
      SELECT m FROM Message m
      JOIN FETCH m.sender
      WHERE m.chatRoom.id IN :roomIds
      AND NOT EXISTS (
          SELECT newer.id FROM Message newer
          WHERE newer.chatRoom.id = m.chatRoom.id AND newer.id > m.id
      )
      """)
  List<Message> findLatestByRoomIds(@Param("roomIds") Collection<Long> roomIds);

  @Query(
      """
      SELECT m FROM Message m
      WHERE m.chatRoom.id = :roomId
      ORDER BY m.kafkaPartition ASC, m.kafkaOffset ASC
      """)
  List<Message> findByRoomIdOrderByKafkaOffset(@Param("roomId") Long roomId);

  // 읽음 처리용: 특정 메시지 이후 안읽은 메시지 수 계산
  @Query(
      """
      SELECT COUNT(m) FROM Message m
      WHERE m.chatRoom.id = :roomId
      AND m.sender.id <> :userId
      AND m.id > :lastReadMessageId
      AND m.createdAt >= :joinedAt
      """)
  int countUnreadMessages(
      @Param("roomId") Long roomId,
      @Param("userId") Long userId,
      @Param("lastReadMessageId") Long lastReadMessageId,
      @Param("joinedAt") LocalDateTime joinedAt);
}
