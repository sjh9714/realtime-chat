> 과거 Kafka·Redis 실험 문서입니다. 2026-10-12부터 기본 그룹 서비스는 [현재 코드 안내](SERVICE_GUIDE.md)와 [검증 기록](VERIFICATION.md)을 기준으로 읽습니다. 아래 기록을 새 서비스의 성능이나 기본 실행 방법으로 해석하지 않습니다.

# 채팅방 조회 API 성능 최적화 기록

> [!WARNING]
> Historical unpinned archive입니다. 이 결과는 현재 room-list와 persistence pipeline의 commit-pinned
> 측정이 아니므로 현재 코드의 성능 evidence로 사용하지 않습니다. 공개 성능 수치는 현재 commit에서
> 환경·명령·raw artifact를 고정해 재측정한 뒤에만 갱신합니다.
>
> **2026-08-07 갱신**: receiver matrix(전달 완전성)는 현재 커밋 `18e7189`에서 커밋을 고정해
> 재측정했습니다. 결과와 조건은 [WebSocket measurement 문서 §5-2-1-a](WEBSOCKET_MEASUREMENT.md)에
> 있습니다. 이 배너는 **이 문서에 남아 있는 REST 조회 수치**에 대해 여전히 유효합니다.

> 이 문서는 실시간 채팅 서비스의 성능 문제를 **발견 → 분석 → 해결 → 검증**하는 과정을 기록한다.
> 단순히 "N+1을 해결했다"가 아니라, 어떤 문제가 있었고 왜 이 방식으로 해결했는지를 설명한다.
>
> 현재 수치는 주로 `GET /api/rooms` 중심의 REST 조회 최적화 결과다. WebSocket 연결 smoke 수치는 send-to-receive end-to-end latency나 메시지 전달 completeness를 측정한 결과로 해석하지 않는다. Receiver matrix 기반 recipient delivery 시나리오 검증은 [WebSocket measurement 문서](WEBSOCKET_MEASUREMENT.md)에 분리한다.

---

## 1. 채팅방 목록 조회 N+1 쿼리 해결

### 1-1. 문제 발견

채팅방 목록 API (`GET /api/rooms`)의 Hibernate SQL 로그에서 비정상적으로 많은 쿼리가 발생하는 것을 확인했다.

**기존 코드 (ChatRoomService.java):**

```java
// Before: Entity를 모두 로드한 뒤 DTO로 변환
@Transactional(readOnly = true)
public List<ChatRoomListResponse> getMyRooms(Long userId) {
    return chatRoomMemberRepository.findAllByUserId(userId).stream()
            .map(member -> ChatRoomListResponse.from(member.getChatRoom(), userId))
            .toList();
}
```

**기존 코드 (ChatRoomListResponse.java):**

```java
public static ChatRoomListResponse from(ChatRoom room, Long userId) {
    int unreadCount = room.getMembers().stream()      // ← LazyLoading 발생!
            .filter(m -> m.getUser().getId().equals(userId))
            .findFirst()
            .map(ChatRoomMember::getUnreadCount)
            .orElse(0);

    return new ChatRoomListResponse(
            room.getId(),
            room.getName(),
            room.getType(),
            room.getMembers().size(),   // ← 또 LazyLoading!
            unreadCount,
            room.getCreatedAt()
    );
}
```

**Hibernate SQL 로그 (spring.jpa.show-sql=true):**

```
-- 1) 내 채팅방 멤버 목록 (1회)
SELECT m.* FROM chat_room_members m WHERE m.user_id = ?

-- 2) 각 방의 ChatRoom Entity 로드 (N회)
SELECT cr.* FROM chat_rooms cr WHERE cr.id = ?      -- 방 1
SELECT cr.* FROM chat_rooms cr WHERE cr.id = ?      -- 방 2
SELECT cr.* FROM chat_rooms cr WHERE cr.id = ?      -- 방 3
...

-- 3) 각 방의 Members 컬렉션 로드 (N회)
SELECT m.* FROM chat_room_members m WHERE m.room_id = ?  -- 방 1의 멤버
SELECT m.* FROM chat_room_members m WHERE m.room_id = ?  -- 방 2의 멤버
SELECT m.* FROM chat_room_members m WHERE m.room_id = ?  -- 방 3의 멤버
...
```

채팅방 5개일 때: **1 + 5(ChatRoom) + 5(Members) = 11회 쿼리**
채팅방 50개일 때: **1 + 50 + 50 = 101회 쿼리**

### 1-2. 분석

문제의 본질은 **Entity 그래프를 전부 로드한 뒤 DTO로 변환하는 패턴**에 있었다.

`ChatRoomListResponse.from()`에서 `room.getMembers()`를 호출할 때마다 Hibernate가 Lazy Loading으로 추가 SELECT를 실행한다. JOIN FETCH로 한 번에 가져와도, DTO 변환 과정에서 컬렉션 접근이 필요하므로 근본적인 해결이 안 된다.

필요한 데이터는 단 6개 필드뿐이다:
- `cr.id`, `cr.name`, `cr.type`, `cr.createdAt` (채팅방 기본 정보)
- `memberCount` (멤버 수: COUNT로 충분)
- `unreadCount` (읽지 않은 메시지 수)

**핵심 질문:** Entity를 로드할 필요가 있는가? → **없다. DB 레벨에서 DTO로 직접 반환하면 된다.**

### 1-3. 해결: JPQL Constructor Expression

Entity 그래프 로드 없이, JPQL에서 DTO를 직접 생성하는 프로젝션 쿼리로 변경했다.

**After: ChatRoomRepository.java**

```java
// N+1 해결: JPQL 프로젝션으로 단일 쿼리
@Query("""
    SELECT new com.realtime.chat.dto.ChatRoomListResponse(
        cr.id, cr.name, cr.type,
        (SELECT COUNT(m2) FROM ChatRoomMember m2 WHERE m2.chatRoom.id = cr.id),
        m.unreadCount, cr.createdAt
    )
    FROM ChatRoomMember m
    JOIN m.chatRoom cr
    WHERE m.user.id = :userId
    """)
List<ChatRoomListResponse> findAllWithMemberInfoByUserId(@Param("userId") Long userId);
```

**After: ChatRoomService.java**

```java
@Transactional(readOnly = true)
public List<ChatRoomListResponse> getMyRooms(Long userId) {
    return chatRoomRepository.findAllWithMemberInfoByUserId(userId);
}
```

**After: ChatRoomListResponse.java** (JPQL 프로젝션용 생성자 추가)

```java
// JPQL 프로젝션용 생성자 (COUNT 결과가 Long이므로 변환)
public ChatRoomListResponse(Long id, String name, RoomType type, Long memberCount,
                            int unreadCount, LocalDateTime createdAt) {
    this(id, name, type, memberCount.intValue(), unreadCount, createdAt);
}
```

> **참고:** JPQL `COUNT()`는 `Long`을 반환하므로, `int memberCount`를 직접 받을 수 없다.
> 별도 생성자에서 `Long → int` 변환 후 기존 `@AllArgsConstructor`를 호출한다.

### 1-4. 검증

**Before:** 채팅방 N개 → 1 + N + N = **2N+1회 쿼리** (방 50개일 때 101회)

**After:** 채팅방 N개 → **1회 쿼리** (서브쿼리 포함, 단일 SQL 실행)

```
-- Hibernate 로그: 단 1회 쿼리
SELECT cr.id, cr.name, cr.type,
       (SELECT COUNT(m2) FROM chat_room_members m2 WHERE m2.room_id = cr.id),
       m.unread_count, cr.created_at
FROM chat_room_members m
JOIN chat_rooms cr ON m.room_id = cr.id
WHERE m.user_id = ?
```

**EXPLAIN ANALYZE 결과** (유저 200명, 채팅방 50개, 멤버 1,039건):

```
Hash Join  (cost=13.29..97.53 rows=6 width=40) (actual time=0.129..0.191 rows=6 loops=1)
  Hash Cond: (cr.id = m.room_id)
  ->  Seq Scan on chat_rooms cr  (actual time=0.007..0.010 rows=50 loops=1)
  ->  Hash  (actual time=0.075..0.075 rows=6 loops=1)
        ->  Bitmap Heap Scan on chat_room_members m  (actual time=0.056..0.063 rows=6 loops=1)
              Recheck Cond: (user_id = 1)
              ->  Bitmap Index Scan on idx_chat_room_members_user_id  (actual time=0.048..0.048 rows=6 loops=1)
                    Index Cond: (user_id = 1)
  SubPlan 1
    ->  Aggregate  (actual time=0.011..0.011 rows=1 loops=6)
          ->  Bitmap Heap Scan on chat_room_members m2  (actual time=0.007..0.009 rows=24 loops=6)
                ->  Bitmap Index Scan on chat_room_members_room_id_user_id_key  (actual time=0.006..0.006 rows=24 loops=6)
                      Index Cond: (room_id = cr.id)
Planning Time: 1.182 ms
Execution Time: 0.392 ms
```

**분석:**
- `idx_chat_room_members_user_id` 인덱스로 해당 유저의 방만 필터링 (Bitmap Index Scan)
- COUNT 서브쿼리는 `UNIQUE(room_id, user_id)` 인덱스를 사용 (Bitmap Index Scan)
- 전체 실행 시간: **0.392ms**: 단일 쿼리로 모든 정보를 반환

---

## 2. DB 인덱스 최적화

### 2-1. 분석 대상

주요 쿼리 4개에 대해 EXPLAIN ANALYZE를 실행하여 인덱스 사용 여부를 확인했다.

| 쿼리 | 용도 | 조건 |
| --- | --- | --- |
| 채팅방 목록 | `GET /api/rooms` | `WHERE user_id = ?` |
| 커서 페이지네이션 | `GET /api/rooms/{id}/messages` | `WHERE room_id = ? AND id < ? ORDER BY id DESC` |
| 멱등성 체크 | Kafka Consumer | `WHERE message_key = ?` |
| unreadCount 계산 | 읽음 처리 | `WHERE room_id = ? AND id > ?` |

### 2-2. 쿼리별 실행 계획

#### (1) 커서 페이지네이션

```sql
SELECT m.*, u.nickname FROM messages m
JOIN users u ON m.sender_id = u.id
WHERE m.room_id = 1 AND m.id < 30000
ORDER BY m.id DESC LIMIT 21;
```

```
Limit  (actual time=0.082..0.189 rows=21 loops=1)
  ->  Nested Loop  (actual time=0.081..0.187 rows=21 loops=1)
        ->  Index Scan Backward using messages_pkey on messages m
              (actual time=0.067..0.155 rows=21 loops=1)
              Index Cond: (id < 30000)
              Filter: (room_id = 1)
              Rows Removed by Filter: 1393
        ->  Memoize  (actual time=0.001..0.001 rows=1 loops=21)
              Cache Key: m.sender_id
              Hits: 0  Misses: 21
              ->  Index Scan using users_pkey on users u
                    (actual time=0.001..0.001 rows=1 loops=21)
                    Index Cond: (id = m.sender_id)
Planning Time: 1.197 ms
Execution Time: 0.258 ms
```

**분석:**
- `messages_pkey` (id)로 역방향 스캔 후 `room_id` 필터링
- `idx_messages_room_id_id(room_id, id DESC)` 복합 인덱스가 존재하지만, PostgreSQL 플래너가 PK 역순 스캔이 더 효율적이라 판단
- `Rows Removed by Filter: 1393`: room_id 필터링으로 제거된 행. 데이터 분포에 따라 복합 인덱스가 더 유리할 수 있음
- 유저 JOIN에 `Memoize` 최적화 적용 (동일 sender 캐싱)
- 실행 시간: **0.258ms**

#### (2) 멱등성 체크 (message_key)

```sql
SELECT EXISTS(SELECT 1 FROM messages WHERE message_key = ?);
```

```
Result  (actual time=0.101..0.102 rows=1 loops=1)
  InitPlan 1
    ->  Index Only Scan using messages_message_key_key on messages
          (actual time=0.096..0.096 rows=1 loops=1)
          Index Cond: (message_key = 'c8c2422a-...'::uuid)
          Heap Fetches: 1
Planning Time: 0.784 ms
Execution Time: 0.439 ms
```

**분석:**
- `UNIQUE(message_key)` 인덱스로 **Index Only Scan**: 테이블 접근 없이 인덱스만으로 결과 반환
- Kafka Consumer가 메시지마다 호출하는 쿼리이므로 인덱스 사용이 필수
- 실행 시간: **0.439ms**

#### (3) unreadCount 계산

```sql
SELECT COUNT(*) FROM messages m WHERE m.room_id = 1 AND m.id > 30000;
```

```
Aggregate  (actual time=1.288..1.289 rows=1 loops=1)
  ->  Bitmap Heap Scan on messages m  (actual time=0.131..1.276 rows=232 loops=1)
        Recheck Cond: ((room_id = 1) AND (id > 30000))
        Heap Blocks: exact=165
        ->  Bitmap Index Scan on idx_messages_room_id_id
              (actual time=0.072..0.072 rows=232 loops=1)
              Index Cond: ((room_id = 1) AND (id > 30000))
Planning Time: 0.466 ms
Execution Time: 1.325 ms
```

**분석:**
- `idx_messages_room_id_id(room_id, id DESC)` 복합 인덱스를 정확히 사용
- Bitmap Index Scan → Bitmap Heap Scan으로 232건만 정확히 필터링
- 이 쿼리는 읽음 처리 시에만 호출되므로 1.3ms는 충분히 빠름

#### (4) 멤버 존재 여부 확인

```sql
SELECT EXISTS(SELECT 1 FROM chat_room_members WHERE room_id = 1 AND user_id = 1);
```

```
Result  (actual time=0.058..0.058 rows=1 loops=1)
  InitPlan 1
    ->  Index Only Scan using chat_room_members_room_id_user_id_key
          (actual time=0.056..0.056 rows=1 loops=1)
          Index Cond: ((room_id = 1) AND (user_id = 1))
          Heap Fetches: 1
Planning Time: 0.317 ms
Execution Time: 0.080 ms
```

**분석:**
- `UNIQUE(room_id, user_id)` 제약 조건이 인덱스 역할 수행
- **Index Only Scan**: 별도 인덱스 추가 없이 UK만으로 최적 성능

### 2-3. 인덱스 설계

총 5개의 커스텀 인덱스를 설계했다. 각각의 역할과 선택 이유를 정리한다.

| 인덱스 | 대상 쿼리 | 인덱스 타입 | 사용 확인 |
| --- | --- | --- | --- |
| `idx_messages_room_id_id(room_id, id DESC)` | 커서 페이지네이션, unreadCount | 복합 B-tree | Bitmap Index Scan |
| `UNIQUE(message_key)` | existsByMessageKey (멱등성) | B-tree UK | Index Only Scan |
| `UNIQUE(room_id, user_id)` | existsByChatRoomIdAndUserId, COUNT 서브쿼리 | B-tree UK | Index Only Scan |
| `idx_chat_room_members_user_id(user_id)` | 채팅방 목록 조회 | B-tree | Bitmap Index Scan |
| `idx_messages_sender_id(sender_id)` | 발신자 기반 조회/관리 | B-tree | 관리 쿼리용 |

**"추가하지 않은" 인덱스:**
- `messages(room_id)` 단일 인덱스: `idx_messages_room_id_id` 복합 인덱스가 이미 커버
- `chat_room_members(room_id)` 단일 인덱스: `UNIQUE(room_id, user_id)`가 이미 커버 (복합 인덱스의 선두 컬럼)
- `messages(created_at)` 인덱스: 현재 시간 기반 조회가 없으므로 불필요 (커서는 id 기반)

---

## 3. Redis Cache Aside

### 3-1. 문제 발견

채팅방 목록(`GET /api/rooms`)은 앱 진입 시 **모든 유저가 반복 호출**하는 API다.
N+1을 해결하여 단일 쿼리가 되었지만, 동일한 유저가 앱을 열 때마다 같은 쿼리를 DB에 실행한다.

채팅방 목록의 특성:
- **조회 빈도 높음**: 앱 진입, 화면 복귀, 새로고침 시마다 호출
- **변경 빈도 낮음**: 방 생성, 참여, 메시지 수신 시에만 변경
- **유저별 독립적**: 각 유저의 목록은 서로 다름

### 3-2. 설계 결정

#### 패턴 선택: Cache Aside

| 패턴 | 동작 | 선택하지 않은 이유 |
| --- | --- | --- |
| **Cache Aside** | 읽기: 캐시 확인 → 미스면 DB 조회 후 캐싱 | **선택** |
| Write Through | 쓰기 시 캐시+DB 동시 갱신 | 캐시 갱신 로직이 복잡 (방 생성 시 모든 멤버의 캐시 갱신 필요) |
| Write Behind | 쓰기 시 캐시만 갱신, 비동기 DB 반영 | 데이터 유실 위험, 채팅 서비스에 부적합 |

#### TTL: 5분

- **너무 짧으면** (30초): 캐시 히트율 낮음, DB 부하 감소 효과 미미
- **너무 길면** (30분): unreadCount 등 변경사항 반영 지연, 사용자 경험 저하
- **5분**: 대부분의 반복 조회를 캐시로 처리하면서, 변경 시에는 명시적 무효화로 즉시 반영

#### 캐시 무효화 전략

캐시는 3가지 시점에 무효화된다:

```java
// (1) 방 생성/참여 → 기존 정책 유지
@CacheEvict(value = "rooms", allEntries = true)
public ChatRoomResponse createDirectRoom(...) { ... }

// (2) 메시지 수신 → 해당 room 멤버 cache만 무효화
// MessagePersistenceConsumer.java
chatRoomMemberRepository.incrementUnreadCountForOtherMembers(roomId, senderId);
List<Long> memberUserIds = chatRoomMemberRepository.findUserIdsByRoomId(roomId);
var roomsCache = cacheManager.getCache("rooms");
if (roomsCache != null) {
    memberUserIds.forEach(roomsCache::evict);
}

// (3) 읽음 처리 → 해당 유저만 무효화
// ReadReceiptService.java
var roomsCache = cacheManager.getCache("rooms");
if (roomsCache != null) { roomsCache.evict(event.getUserId()); }
```

| 이벤트 | 무효화 범위 | 이유 |
|--------|-----------|------|
| 방 생성/참여 | `allEntries = true` | 새 방/참여 변경은 영향 범위가 넓어 기존 정책 유지 |
| 메시지 수신 | room member별 `cache.evict(userId)` | 해당 room 멤버의 unreadCount/lastMessage만 변경 |
| 읽음 처리 | `cache.evict(userId)` | 해당 유저의 unreadCount만 변경 |

### 3-3. 구현 시 겪은 문제

#### (1) LocalDateTime 직렬화 오류

```
com.fasterxml.jackson.databind.exc.MismatchedInputException:
  Cannot deserialize value of type `java.time.LocalDateTime`
```

Redis에 캐시 저장 시 `GenericJackson2JsonRedisSerializer`가 기본 `ObjectMapper`를 사용하는데,
이 ObjectMapper에는 `JavaTimeModule`이 등록되어 있지 않아 `LocalDateTime` 직렬화/역직렬화가 실패했다.

**해결:** 커스텀 ObjectMapper 구성

```java
@Bean
public CacheManager cacheManager(RedisConnectionFactory connectionFactory) {
    ObjectMapper objectMapper = new ObjectMapper();
    objectMapper.registerModule(new JavaTimeModule());  // LocalDateTime 지원
    objectMapper.disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
    objectMapper.activateDefaultTyping(
            objectMapper.getPolymorphicTypeValidator(),
            ObjectMapper.DefaultTyping.NON_FINAL);  // 타입 정보 포함 (역직렬화 시 필요)

    RedisCacheConfiguration config = RedisCacheConfiguration.defaultCacheConfig()
            .entryTtl(Duration.ofMinutes(5))
            .serializeValuesWith(
                    RedisSerializationContext.SerializationPair.fromSerializer(
                            new GenericJackson2JsonRedisSerializer(objectMapper)));

    return RedisCacheManager.builder(connectionFactory)
            .cacheDefaults(config)
            .build();
}
```

#### (2) Jackson 역직렬화 시 기본 생성자 필요

```
com.fasterxml.jackson.databind.exc.InvalidDefinitionException:
  Cannot construct instance of `ChatRoomListResponse`
```

`GenericJackson2JsonRedisSerializer`는 JSON을 객체로 복원할 때 기본 생성자 + setter를 사용한다.
기존에는 `@AllArgsConstructor`만 있어서 역직렬화가 실패했다.

**해결:** `@NoArgsConstructor` 추가

```java
@Getter
@NoArgsConstructor   // ← 추가: Jackson 역직렬화용
@AllArgsConstructor
public class ChatRoomListResponse { ... }
```

### 3-4. 검증

**캐시 미스 (첫 번째 요청):**
1. Redis에서 `rooms::1` 키 조회 → 없음 (MISS)
2. DB 쿼리 실행 (Hibernate SQL 로그에 SELECT 출력)
3. 결과를 Redis에 저장 (`SET rooms::1 [JSON] EX 300`)

**캐시 히트 (두 번째 요청):**
1. Redis에서 `rooms::1` 키 조회 → 있음 (HIT)
2. DB 쿼리 **실행 안 됨** (Hibernate SQL 로그 없음)
3. Redis에서 바로 반환

**캐시 무효화 (메시지 수신 후):**
1. Kafka Consumer가 메시지 저장 + unreadCount 증가
2. 해당 room 멤버 userId를 조회
3. 각 멤버의 `rooms::{userId}` cache만 evict
4. 다음 요청 시 DB에서 새로 조회 → 변경된 unreadCount 반영

```bash
# Redis CLI로 캐시 키 확인
$ redis-cli KEYS "rooms::*"
1) "rooms::1"
2) "rooms::2"

# TTL 확인 (5분 = 300초)
$ redis-cli TTL "rooms::1"
(integer) 287
```

### 3-5. 알려진 한계

메시지 수신 시 전체 clear는 제거했고, 현재는 해당 room 멤버의 cache만 선택적으로 무효화한다. 따라서 방 A의 메시지가 방 A와 관계없는 사용자의 채팅방 목록 cache를 지우지 않는다.

**남은 한계:**
- 방 생성/참여는 아직 기존 `allEntries=true` 정책을 유지한다.
- 채팅이 매우 활발한 room의 멤버는 메시지 저장마다 cache가 evict되므로 cache hit rate가 낮아질 수 있다.
- REST 조회 중심 k6 결과는 메시지 쓰기가 거의 없는 조건이므로, 실제 채팅 트래픽보다 cache hit rate가 높게 나올 수 있다.

**개선 방향:** mixed k6 시나리오로 조회/쓰기/읽음 처리가 섞인 상황의 cache hit rate와 latency를 별도 측정한다.

---

## 4. k6 부하테스트

### 4-1. 테스트 환경

| 항목 | 사양 |
|------|------|
| OS | macOS (Apple Silicon) |
| Docker | Docker Desktop (CPU 4코어, 메모리 8GB) |
| PostgreSQL | 16-alpine |
| Redis | 7-alpine |
| Kafka | apache/kafka:3.9.0 (KRaft, 파티션 6개) |
| 앱 서버 | Spring Boot 3.4.3, Java 21, Docker 컨테이너 2대 |
| 부하 도구 | k6 v1.5.0 (호스트에서 실행) |

### 4-2. 채팅방 조회 API 부하테스트 (Before/After 비교)

**시나리오:** 200 VU, 50초 (워밍업 10s → 최대부하 30s → 쿨다운 10s)
**플로우:** 회원가입(setup) → 그룹 채팅방 10개 생성 → 200명 전원 참여 → 채팅방 목록/상세/메시지 이력 조회
**핵심:** 모든 유저가 10개 채팅방의 멤버 → Before는 방 10개에 대해 N+1 쿼리 발생, After는 단일 쿼리

#### 최적화 전 (Before: N+1 문제 발생 + 캐시 없음)

| 메트릭 | 결과 |
|--------|------|
| 총 요청 수 | 67,417 |
| RPS (초당 요청) | **937** |
| p50 응답시간 | **54.27ms** |
| p90 응답시간 | 172.33ms |
| p95 응답시간 | **212.85ms** |
| 에러율 | 0% |
| 체크 성공률 | 100% |

#### 최적화 후 (After: 단일 쿼리 + Redis 캐싱)

| 메트릭 | 결과 |
|--------|------|
| 총 요청 수 | 118,900 |
| RPS (초당 요청) | **1,598** |
| p50 응답시간 | **16.56ms** |
| p90 응답시간 | 109.37ms |
| p95 응답시간 | **149.22ms** |
| 에러율 | 0% |
| 체크 성공률 | 100% |

#### Before vs After 비교

| 메트릭 | Before | After | 개선 |
|--------|--------|-------|------|
| RPS | 937 | 1,598 | **+70.5%** |
| p50 응답시간 | 54.27ms | 16.56ms | **-69.5%** |
| p90 응답시간 | 172.33ms | 109.37ms | **-36.5%** |
| p95 응답시간 | 212.85ms | 149.22ms | **-29.9%** |
| 총 처리량 | 67,417 | 118,900 | **+76.4%** |

**분석:**
- **RPS 70.5% 증가:** 937 RPS → 1,598 RPS. 총 요청 수는 67,417건에서 118,900건으로 76.4% 증가
- **주된 기여: N+1 해결:** Before는 채팅방 목록 호출마다 약 21개 쿼리(1+10+10)를 실행하지만, After는 1개 쿼리로 통합. DB 부하 감소가 RPS 증가의 핵심 원인
- **보조 기여: Redis 캐싱:** 동일 유저의 반복 호출 시 DB 조회를 줄여 p50 개선에 기여했을 가능성이 있다. 이 테스트는 N+1 제거와 캐싱을 함께 적용한 결과이므로 캐시 단독 효과는 별도 분리 측정하지 않았다.
- **테일 레이턴시(p95) 30% 개선:** Before의 p95 212ms에는 DB 커넥션 풀 경합에 의한 대기시간이 포함

> **테스트 한계:** 이 시나리오는 **조회 전용**이며 메시지 전송이 포함되지 않는다.
> 실제 운영에서는 메시지 수신마다 캐시가 무효화되므로 캐시 히트율이 낮아진다.
> 따라서 RPS 70% 개선 중 대부분은 **N+1 해결에 의한 것**이며, 캐시의 기여분은 제한적이다.
> 캐시의 한계와 개선 방향은 [3-5. 알려진 한계](#3-5-알려진-한계)에서 다룬다.

### 4-3. WebSocket 연결 안정성 부하테스트

**시나리오:** 100 VU, 50초 (워밍업 10s → 최대부하 30s → 쿨다운 10s)
**플로우:** 회원가입(setup) → STOMP 연결 → 채팅방 구독 → 메시지 5건 전송 → 제한된 시간 수신 대기

이 결과는 WebSocket 연결 안정성과 간단한 STOMP send/receive smoke 흐름을 본 것이다. send-to-receive end-to-end latency, 수신 completeness, 메시지 순서 정확도를 검증한 결과가 아니다.

#### 단일 인스턴스 결과

| 메트릭 | 결과 |
|--------|------|
| 동시 WebSocket 세션 | 579 |
| 전송 메시지 수 | 2,895 (579 세션 x 5건) |
| 수신 메시지 수 | 579 |
| STOMP 연결 시간 p95 | **5.52ms** |
| 세션 지속시간 | 4.5s (전송 2.5s + 수신 대기 2s) |
| 체크 성공률 | 100% (WebSocket 연결 성공) |

#### 2대 스케일아웃 결과

| 메트릭 | app-1 (8081) | app-2 (8082) | 합계 |
|--------|-------------|-------------|------|
| 동시 세션 | 579 | 579 | **1,158** |
| 전송 메시지 | 2,895 | 2,895 | **5,790** |
| STOMP 연결 p95 | 3.67ms | 3.05ms | - |
| 체크 성공률 | 100% | 100% | 100% |

#### 분석

- **스케일아웃 연결 안정성:** 단일 인스턴스 579 session, 2대 합산 1,158 session에서 WebSocket 연결 체크 성공률 100%
- **제한된 메시지 smoke:** 테스트는 메시지를 전송하고 `MESSAGE` frame 수신 여부를 카운트하지만, 모든 전송 메시지의 수신 완료를 claim하지 않으며 검증하지 않는다.
- **수신 메시지 수가 전송 수보다 적은 이유:** 메시지가 Kafka → DB → Redis Pub/Sub → WebSocket 경로를 거치는 비동기 처리이며, 테스트에서 2초 수신 대기 후 연결을 종료하기 때문이다.
- **측정하지 않은 것:** send-to-receive p95 latency, 수신 completeness, room별 순서 정확도는 이 결과에 포함되지 않는다.

### 4-4. Mixed Chat Scenario

`k6/mixed-chat-test.js`를 추가했다.

**플로우:** 회원가입 또는 토큰 사용 → 채팅방 목록 조회 → 메시지 이력 조회 → WebSocket 연결 → room topic/user ack queue 구독 → 메시지 전송 → ACK/NACK 수신 → 읽음 처리 API 호출

**기록 지표:**
- HTTP RPS, p95 latency, error rate는 k6 기본 metric으로 확인
- `message_send_ack_latency`: STOMP SEND부터 Kafka publish ACK 수신까지
- `send_to_receive_latency`: 발신자가 자기 메시지 content marker를 room topic에서 다시 관측한 경우에만 기록. 실제 수신자 send-to-receive latency나 전체 delivery completeness가 아니다.
- `read_receipt_api_latency`: 읽음 처리 API 응답 시간
- `messages_sent`, `acks_received`, `nacks_received`, `messages_received`, `errors`
- `ws_connection_success_rate`: WebSocket upgrade 성공률
- `ack_success_rate`: 전송 메시지 중 ACK 수신 비율
- `nack_rate`: 전송 메시지 중 NACK 수신 비율
- `delivery_success_rate`: 발신자 self echo가 room topic에서 다시 관측된 비율. 전체 receiver delivery completeness가 아니다.
- `websocket_connection_failures`: WebSocket 연결 실패 수

서버 내부 Micrometer metric은 별도로 둔다. `chat.messages.received`와
`chat.room.fanout.latency`는 Redis room channel 수신 후 STOMP room topic 브로드캐스트 호출까지의
서버 처리 경계이며, receiver client가 실제로 MESSAGE frame을 받은 지표가 아니다.
`chat.messages.dlt.routed`, `chat.messages.dlt.replayed`, `chat.rooms.cache.evictions`는 운영
관측용 counter이지만, 아직 공개 benchmark 수치로 기록하지 않는다. cache hit / miss는 Spring
cache metric 이름과 tag를 확인한 뒤 별도 측정으로 기록한다.

**실행 예시:**

```bash
k6 run \
  --env BASE_URL=http://localhost:8081 \
  --env WS_URL=ws://localhost:8081/ws \
  --env VUS=50 \
  --env DURATION=30s \
  --summary-export=k6/results/mixed-chat-summary.json \
  k6/mixed-chat-test.js
```

Smoke 확인:

```bash
k6 run \
  --env BASE_URL=http://localhost:8081 \
  --env WS_URL=ws://localhost:8081/ws \
  --env SMOKE=1 \
  k6/mixed-chat-test.js
```

**결과 기록 템플릿:**

| 구분 | 값 | 조건 |
| --- | --- | --- |
| HTTP RPS | 추가 측정 예정 | 실행 후 기록 |
| HTTP p95 | 추가 측정 예정 | 실행 후 기록 |
| `message_send_ack_latency` p95 | 추가 측정 예정 | 실행 후 기록 |
| `send_to_receive_latency` p95 | 추가 측정 예정 | 실행 후 기록 |
| ACK success rate | 추가 측정 예정 | 실행 후 기록 |
| NACK rate | 추가 측정 예정 | 실행 후 기록 |
| delivery success rate | 추가 측정 예정 | 실행 후 기록 |
| read receipt API p95 | 추가 측정 예정 | 실행 후 기록 |

**결과:** local smoke 실행 확인, 10-room/50-user mixed HTTP probe repeat3는 시나리오 검증

2026-05-22에 `SMOKE=1`, 1 VU 조건으로 local 단일 인스턴스 mixed chat smoke를 실행해 REST 조회,
WebSocket 연결, 메시지 전송, ACK 수신, 발신자 self echo 관측, 읽음 처리 API 호출 경로가 함께 통과함을
확인했다. 보존 위치는
[`docs/evidence/MIXED_CHAT_SMOKE_2026-05-22.md`](evidence/MIXED_CHAT_SMOKE_2026-05-22.md)이다.

이 결과는 작은 smoke이므로 mixed traffic 기준 RPS/p95 benchmark, 실제 수신자 send-to-receive latency,
수신 completeness, room-global ordering 결과로 기록하지 않는다.

2026-05-23에는 `scripts/ws-delivery-runner.mjs --mixed-http-probes true`로 10 rooms / room당 50 users
local repeat3를 실행했다. 이 결과는 k6 RPS benchmark가 아니라, 같은 artifact 안에 room list, message
history, read receipt HTTP probe를 남긴 receiver matrix 시나리오 검증이다.

| run | accepted sends | expected | unique | missing | duplicate | receiver p95 | HTTP failed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 100 | 4,900 | 4,900 | 0 | 0 | 20ms | 0 / 30 |
| 2 | 100 | 4,900 | 4,900 | 0 | 0 | 18ms | 0 / 30 |
| 3 | 100 | 4,900 | 4,900 | 0 | 0 | 20ms | 0 / 30 |

세 run 모두 `scripts/validate-delivery-evidence.mjs`를 통과했다. 요약은
[`docs/evidence/MIXED_TRAFFIC_10ROOMS_50USERS_REPEAT3_2026-05-23.md`](evidence/MIXED_TRAFFIC_10ROOMS_50USERS_REPEAT3_2026-05-23.md)에
분리한다. 이 결과도 local 단일 앱 시나리오 검증이며 claim boundary: production, multi-instance, 1,000-session mixed
benchmark나 cache hit ratio claim으로 확장하지 않는다.

### 4-5. Receiver Matrix Tool Validation, Not Public Benchmark

`scripts/ws-delivery-runner.mjs`를 추가했다. 이 스크립트는 Node built-in `fetch`와 `WebSocket`으로
test user와 group room을 만들고, 각 member의 STOMP `CONNECTED`를 확인한 뒤 room/ACK/ERROR/PERSISTED
`SUBSCRIBE`를 보낸다. send window는 `CONNECTED` 확인과 settle delay 이후 시작하고, room/status
`SUBSCRIBE` receipt는 기본적으로 진단값으로만 기록한다. 결과는 `scripts/delivery-matrix.mjs`로
검산한다. room topic receipt까지 hard barrier로 확인해야 할 때는 `--require-room-receipts true`,
status queue receipt까지 확인해야 할 때는 `--require-status-receipts true`를 별도 실행에 사용한다.

```bash
node scripts/ws-delivery-runner.mjs \
  --base http://localhost:8081 \
  --ws ws://localhost:8081/ws,ws://localhost:8082/ws \
  --users 10 \
  --senders 2 \
  --messages 5 \
  --subscribe-receipt-timeout-ms 5000 \
  --status-subscribe-settle-ms 250 \
  --drain-ms 5000 \
  --out-dir artifacts/ws/smoke
```

`status.jsonl`은 `/user/queue/messages/ack`, `/user/queue/messages/error`,
`/user/queue/messages/persisted`에서 관측한 `ACCEPTED`, `FAILED`, `PERSISTED` 상태를 기록한다.
matrix summary는 전체 SEND 시도 수와 별도로 `acceptedDelivery`, `persistedDelivery`,
`statuslessSends`를 제공한다. 따라서 후속 실행에서는 ACK가 확인된 메시지와 ACK가 없는 메시지를
분리해 delivery completeness를 해석해야 한다.
옵션으로 `--mixed-http-probes true`를 켜면 room list, message history, read receipt HTTP probe가
`http.jsonl`과 `mixedHttp` summary에 별도로 남는다. 이 로그는 mixed REST 경로 관측용이며 receiver
delivery denominator를 바꾸지 않는다.

2026-05-22 로컬 Docker Compose에서 app-1/app-2에 receiver를 나눠 붙이고 low-rate receiver matrix를
검산했다. 이 결과는 작은 local baseline이며, 운영 성능 claim이나 전체 WebSocket benchmark가 아니다.
raw 요약 수치는 public performance table이 아니라
[`docs/evidence/RECEIVER_MATRIX_SMOKE_2026-05-22.md`](evidence/RECEIVER_MATRIX_SMOKE_2026-05-22.md)에
증거 snapshot으로만 분리했다.

| 항목 | 값 |
| --- | --- |
| 목적 | receiver matrix / status denominator 검산 경로 확인 |
| 실행 조건 | users 10, senders 2, messages per sender 5, send interval 125ms |
| 확인한 경로 | member / send / receive / status JSONL 생성과 accepted / persisted / statusless 분리 |
| 최신 local baseline | accepted sends 10, expected 90 / unique delivery 90 / missing 0 / duplicate 0 |
| local diagnostic latency snapshot | p50 16ms, p95 239ms, p99 240ms, 공개 성능 지표 아님 |
| 공개 지표 여부 | 큰 시나리오/반복 benchmark의 send-to-receive latency와 delivery completeness는 추가 측정 예정 |
| 보존 위치 | `docs/evidence/RECEIVER_MATRIX_SMOKE_2026-05-22.md` |

2026-05-22에 같은 runner로 단일 방 50명 local receiver run도 실행했습니다.

| 항목 | 값 |
| --- | --- |
| 목적 | 1 room / 50 users receiver matrix representative local run |
| 실행 조건 | users 50, senders 5, messages per sender 20, send interval 100ms |
| status denominator | accepted sends 100, failed 0, statusless 0 |
| delivery matrix | expected 4,900 / unique delivery 4,900 / missing 0 / duplicate 0 |
| local diagnostic latency snapshot | p50 18ms, p95 31ms, p99 139ms, 공개 성능 지표 아님 |
| ordering 해석 | sender-local diagnostic 3건, room-global ordering claim 아님 |
| 보존 위치 | `docs/evidence/receiver-matrix-50users-20260522-summary.json` |

이 결과는 단일 local run이므로 반복 benchmark나 운영 성능 claim으로 확장하지 않습니다. room-global ordering은
persisted message id 또는 Kafka offset 기반 sequence를 기록한 뒤 별도 검증해야 합니다.

### 4-4. 50-user receiver matrix repeat3

같은 Docker Compose app-1/app-2 환경에서 50-user receiver matrix를 3회 반복했습니다. 이 실행은
local scenario evidence이며, 500/1,000 session 규모나 운영 성능 claim으로 확장하지 않습니다.

| run | accepted sends | expected | unique | missing | duplicate | completeness | p50 | p95 | p99 | max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 100 | 4,900 | 4,900 | 0 | 0 | 100% | 18ms | 38ms | 127ms | 229ms |
| 2 | 100 | 4,900 | 4,900 | 0 | 0 | 100% | 16ms | 23ms | 36ms | 47ms |
| 3 | 100 | 4,900 | 4,900 | 0 | 0 | 100% | 16ms | 24ms | 27ms | 32ms |

요약 JSON은 `docs/evidence/receiver-matrix-50users-repeat3-20260522-summary.json`에 보존했습니다.
세 번 모두 accepted sends 100, statusless 0, failed 0이며, p95 범위는 23-38ms입니다. 이 수치는
recipient 기준 local receiver matrix 반복 검증으로만 사용하고, production mixed traffic p95나
room-global ordering 수치로 해석하지 않습니다.

### 4-5. 500-user receiver matrix repeat3 local scenario

같은 Docker Compose app-1/app-2 환경에서 500-user receiver matrix를 3회 반복했습니다. 이 실행은
accepted-send 기준 receiver fan-out 경로를 더 큰 단일 room에서 확인한 scenario evidence이며,
운영 성능 claim으로 확장하지 않습니다.

| 항목 | 값 |
| --- | --- |
| 목적 | 1 room / 500 users receiver matrix repeat3 local scenario |
| 실행 조건 | users 500, senders 5, messages per sender 20, send interval 100ms |
| status denominator | 각 run accepted sends 100, failed 0, statusless 0 |
| delivery matrix | 각 run expected 49,900 / unique delivery 49,900 / missing 0 / duplicate 0 |
| local diagnostic latency snapshot | p50 28-29ms, p95 37-47ms, p99 46-233ms, 공개 성능 지표 아님 |
| ordering 해석 | sender-local diagnostic 311/473/0건, room-global ordering claim 아님 |
| 보존 위치 | `docs/evidence/receiver-matrix-500users-20260522-summary.json` |

세 실행에서 PERSISTED status는 0건이므로 persisted-delivery 근거가 아니라 accepted-send 기준 receiver
fan-out 검증으로만 해석합니다. Claim boundary: production mixed traffic p95와 production benchmark는 별도 측정 대상입니다.

### 4-6. 1,000-user receiver matrix repeat3 local scenario

같은 Docker Compose app-1/app-2 환경에서 1,000-user receiver matrix를 3회 반복했습니다. 이 실행은
recipient delivery와 persisted DB `messageId` 기반 room-global ordering diagnostic을 확인한 local
scenario evidence이며, mixed traffic 또는 운영 성능 claim으로 확장하지 않습니다.

| run | accepted sends | persisted sends | expected | unique | missing | duplicate | completeness | p50 | p95 | p99 | max | room-global out-of-order |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 100 | 100 | 99,900 | 99,900 | 0 | 0 | 100% | 30ms | 45ms | 75ms | 98ms | 0 |
| 2 | 100 | 100 | 99,900 | 99,900 | 0 | 0 | 100% | 31ms | 50ms | 75ms | 90ms | 0 |
| 3 | 100 | 100 | 99,900 | 99,900 | 0 | 0 | 100% | 30ms | 45ms | 58ms | 70ms | 0 |

요약은 `docs/evidence/receiver-matrix-1000users-repeat3-20260523-summary.json`와
`docs/evidence/RECEIVER_MATRIX_1000USERS_REPEAT3_2026-05-23.md`에 보존했습니다. raw artifact root는
`artifacts/ws/20260523T005158Z-receiver-matrix-1000users-repeat3`이며, git에는 포함하지 않습니다.

같은 runner로 sender당 20 messages를 50ms 간격으로 보낸 smoke에서는 기본 SEND rate limit을 넘길 수
있어 expected 360건 중 170건만 unique delivery로 관측했다. 당시 runner는 ACK/NACK/status 로그가 없어
ACK 미수신 또는 rate-limited send를 delivery matrix 분모에서 분리하지 못했으므로, 이 missing count는
fan-out 손실이나 delivery success rate로 해석하지 않는다.

Smoke 과정에서 Redis PatternTopic 수신 channel을 그대로 목적지로 사용하면 `/topic/room.*`로
브로드캐스트되는 문제가 드러났다. `RedisPubSubService`는 payload의 `roomId`로
`/topic/room.{roomId}`를 계산하도록 고쳤고, unit test로 고정했다.

현재 runner는 기본 barrier를 `CONNECTED` + settle delay로 두며, 최신 low-rate baseline은 accepted
send 기준 delivery matrix와 latency snapshot을 남겼다. 다만 sample이 작고 단일 local run이므로 큰
시나리오의 delivery completeness와 latency를 측정 완료로 올리기 전에는 더 큰 시나리오와 반복 로그를
함께 검토한다.
현재 `roomSequence`는 sender별 sequence이므로 `sender-local order diagnostic`은 smoke 진단용이며
room 전체 ordering 성능 지표가 아니다.

---

## 5. 인덱스 전체 커버리지

| 인덱스 | 테이블 | 대상 쿼리 | 타입 |
|--------|--------|----------|------|
| `idx_messages_room_id_id(room_id, id DESC)` | messages | 커서 페이지네이션, countUnreadMessages | Bitmap Index Scan |
| `messages_message_key_key UNIQUE(message_key)` | messages | existsByMessageKey (멱등성 체크) | Index Only Scan |
| `chat_room_members_room_id_user_id_key UNIQUE(room_id, user_id)` | chat_room_members | existsByChatRoomIdAndUserId, COUNT 서브쿼리 | Index Only Scan |
| `idx_chat_room_members_user_id(user_id)` | chat_room_members | findAllWithMemberInfoByUserId (채팅방 목록) | Bitmap Index Scan |
| `idx_messages_sender_id(sender_id)` | messages | 발신자 기반 조회 (관리/검색) | B-tree |

**결론:** 주요 조건 컬럼은 인덱스를 사용한다. 다만 작은 테이블인 `chat_rooms`는 planner가 Sequential Scan을 선택한 구간이 있으므로, "모든 테이블에서 Sequential Scan이 없다"고 주장하지 않는다.

---

## 6. 정리

| 최적화 | Before | After | 개선 효과 |
|--------|--------|-------|----------|
| N+1 쿼리 | 방 N개 → 2N+1회 쿼리 | 1회 쿼리 (JPQL 프로젝션) | 쿼리 수 O(N) → O(1) |
| 인덱스 | 일부 핵심 조건에 인덱스 활용 부족 | 주요 조건 컬럼에서 인덱스 사용 확인 | 데이터 증가 시에도 핵심 조회 경로를 안정화 |
| 캐시 | 매 요청마다 DB 조회 | 캐시 히트 시 DB 조회 0회 | 반복 조회 시 DB 부하 제거 |
| 부하테스트 (REST 조회) | 937 RPS, p50 54ms | 1,598 RPS, p50 16ms | **RPS +70%**, **p50 -69%** |
| 부하테스트 (WS 연결) | - | 579 동시 session, 0% 연결 실패 | 2대 local smoke에서 1,158 session 연결 체크, 선형 확장 claim 아님 |
| Receiver matrix | - | 50-user local repeat3 모두 completeness 100%, p95 23-38ms / 500-user local repeat3 모두 completeness 100%, p95 37-47ms | recipient 기준 시나리오 검증, 운영 성능 claim 아님 |
| Mixed HTTP probe receiver matrix | - | 10-room/50-user local repeat3 모두 completeness 100%, receiver p95 18-20ms, HTTP failed 0/90 | local 단일 앱 시나리오 검증, production benchmark 아님 |
| Mixed chat k6 scenario | - | local smoke 실행 확인 | RPS benchmark는 추가 측정 예정 |

---

## 7. 한계 및 개선 방향

### 7-1. 캐시 무효화 범위

**현재:** 메시지 저장 시 해당 room 멤버의 `rooms::{userId}` cache만 evict한다.

**한계:** 방 생성/참여는 기존 정책을 유지하므로 일부 상황에서는 영향 범위가 넓다. 또한 메시지가 매우 활발한 room의 멤버는 cache가 자주 evict되어 hit rate가 낮아질 수 있다.

**개선 방향:** mixed chat 부하 테스트로 실제 조회/쓰기 혼합 상황의 cache hit rate를 측정하고, 방 생성/참여도 영향 사용자 중심으로 줄인다.

### 7-2. 부하테스트 시나리오

**현재:** k6 REST API 테스트는 조회 전용이며, 기존 WebSocket 테스트는 연결 안정성과 제한된 send/receive smoke 성격이다.

**한계:** 실제 트래픽은 읽기(채팅방 목록, 메시지 이력)와 쓰기(메시지 전송, 읽음 처리)가 혼합된다. local 시나리오 검증은 있지만 claim boundary: production send-to-receive end-to-end latency, 수신 completeness, 메시지 순서 정확도 수치는 아직 없다.

**개선 방향:** `k6/mixed-chat-test.js`의 local smoke와 10-room/50-user mixed HTTP probe repeat3는
통과했지만, claim boundary: production RPS/p95와 cache hit ratio를 공개 benchmark로 올리려면 더 큰 환경과 반복 실행을
별도로 기록해야 한다.

### 7-3. 테스트 환경

**현재:** Docker Desktop (CPU 4코어, 메모리 8GB) 위에서 앱 2대 + DB + Redis + Kafka를 모두 구동.

**한계:** 모든 컴포넌트가 동일 머신에서 리소스를 경합하므로, 프로덕션 환경(전용 DB 서버, 네트워크 분리)과 절대 수치가 다를 수 있다. Before/After의 **상대적 개선 비율**은 유효하지만, 절대 RPS는 참고치로 봐야 한다.
