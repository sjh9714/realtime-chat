# Realtime Chat

> 서버가 여러 대로 늘어나도 메시지가 사라지거나 두 번 보이지 않도록 **저장 후 전달 · 교차 노드 전파 · 단절 구간 복구 · 목록 조회 최적화**를 직접 재현하고 측정한 다중 서버 실시간 채팅 서비스

[포트폴리오 상세](https://sjh9714.vercel.app/projects/realtime-chat) · [서비스 · 코드 안내](docs/SERVICE_GUIDE.md) · [구조 설명](docs/ARCHITECTURE.md) · [Redis 구성의 한계](docs/REDIS_LIMITATIONS.md) · [검증 기록](docs/VERIFICATION.md)

<table>
  <thead>
    <tr>
      <th width="12%">항목</th>
      <th width="88%">내용</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>구분</td>
      <td>개인 프로젝트 · 설계 · 구현 · 다중 노드 장애 재현 및 측정 전체 (2026.02 ~ 2026.04)</td>
    </tr>
    <tr>
      <td>기술</td>
      <td>Java 21 · Spring Boot 3.4 · WebSocket(STOMP) · Apache Kafka · Redis 7 Pub/Sub · PostgreSQL 16 · React 19 · Zustand</td>
    </tr>
  </tbody>
</table>

## 서비스 소개와 주요 화면

소규모 팀이 1:1과 그룹 대화를 오가는 실시간 채팅 서비스입니다. 서버가 2대로 나뉘어도 방장은 7일 유효 초대 링크 발급 · 권한 이전 · 내보내기를 수행할 수 있고, 사용자는 전송 접수(`ACCEPTED`)와 DB 저장 완료(`PERSISTED`) 상태를 구분해 보며, 연결이 끊겼다 돌아와도 놓친 메시지를 자동으로 이어 받습니다.

<table>
  <tr>
    <td align="center" width="50%" valign="top"><img src="docs/assets/screens/conversation.png" alt="Realtime Chat 1:1 대화와 서버 저장 완료 상태 표시 화면" width="100%" /><br/><sub><b>1. 1:1 실시간 대화</b><br/>DB 커밋 뒤 <code>서버 저장 완료</code> 상태 표시</sub></td>
    <td align="center" width="50%" valign="top"><img src="docs/assets/screens/demo-desktop.png" alt="Realtime Chat 그룹 생성과 팀 대화 화면" width="100%" /><br/><sub><b>2. 그룹 채팅 · 방 생성</b><br/>다중 서버(app-1 · app-2) 실시간 전파</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="30%" valign="middle"><img src="docs/assets/screens/group-management-mobile.png" alt="방장이 7일 초대 링크와 구성원을 관리하는 모바일 화면" width="210" /><br/><sub><b>3. 모바일 구성원 · 초대 관리</b><br/>7일 초대 링크 · 방장 권한 이전</sub></td>
    <td valign="middle" width="70%">
      <b>핵심 기능과 연결 컨트롤러 · 서비스</b><br/><br/>
      <ul>
        <li><b>1:1 · 그룹 · 초대</b>: 그룹 생성, 7일 유효 초대 링크 발급 · 폐기, 방장 이전 · 퇴장 (<code>ChatRoomController</code> · <code>GroupService</code>)</li>
        <li><b>실시간 메시지</b>: STOMP 송수신, 접수(<code>ACCEPTED</code>) / 저장 완료(<code>PERSISTED</code>) 분리, BOT 안내봇 (<code>ChatMessageController</code> · <code>ChatMessageProducer</code>)</li>
        <li><b>단절 복구 · 기록</b>: 커서 기반 이전 기록 조회 및 마지막 수신 ID 이후 보충 동기화 (<code>MessageController</code> · <code>MessageService</code>)</li>
        <li><b>목록 · 읽음 · 캐시</b>: 최근 메시지 순 정렬, 읽음 처리, 영향 사용자만 선택 무효화 (<code>ChatRoomService</code> · <code>ReadReceiptConsumer</code>)</li>
      </ul>
    </td>
  </tr>
</table>

## 시스템 구조

사용자가 `app-1` · `app-2`에 나뉘어 접속해도 서버끼리 직접 주소를 알지 않습니다. Kafka 방 ID 파티션으로 순서를 직렬화하고, 단일 저장 컨슈머가 PostgreSQL 커밋에 성공한 뒤에만 message ID와 함께 Redis Pub/Sub으로 모든 노드에 전파합니다.

```mermaid
flowchart LR
  App1["채팅 서버 app-1<br/>STOMP · WebSocket"] -->|roomId 파티션| Kafka["Apache Kafka KRaft<br/>같은 방 순서 직렬화"]
  Kafka --> Consumer["단일 저장 컨슈머<br/>실패 시 ACK 보류"]
  Consumer -->|1. DB 커밋| PG["PostgreSQL 16<br/>메시지 영속화 · DTO 목록"]
  Consumer -->|2. 커밋 후 전파| Redis["Redis 7 Pub/Sub<br/>전체 노드 전파 · 캐시 무효화"]
  Redis --> App1
  Redis --> App2["채팅 서버 app-2<br/>STOMP · WebSocket"]
```

## 메시지 생명주기와 재연결 순서

```mermaid
sequenceDiagram
  actor Sender as 발신자 (app-1)
  participant Kafka as Kafka (roomId 파티션)
  participant Consumer as 단일 저장 컨슈머
  participant DB as PostgreSQL
  participant Redis as Redis Pub/Sub
  actor Receiver as 수신자 (app-2)

  Sender->>Kafka: 메시지 발행
  Kafka->>Consumer: 파티션 순서대로 소비
  Consumer->>DB: INSERT + 트랜잭션 커밋
  alt DB 커밋 성공
    Consumer->>Redis: 확정된 messageId 브로드캐스트
    Redis-->>Receiver: app-2 세션으로 실시간 전달
  else DB 저장 실패
    Consumer-->>Kafka: ACK 보류 (브로드캐스트 생략 · 유령 0건)
  end
  Note over DB,Receiver: 5초 단절 후 재연결 복구<br/>구독 복구 -> lastMessageId 이후 조회 -> ID 중복 제거
```

## 주요 설계 결정과 트레이드오프 (2026-12-01 서버 2대 3회 반복 측정)

### 1. 저장 후 전달: 유령 메시지 `50건 → 0건`

- **대안 비교**: 먼저 브로드캐스트하고 DB 저장 실패 시 취소(Compensation) 이벤트를 보내면 없는 메시지가 잠깐이라도 노출되고, 취소 전달 자체가 실패할 위험이 남습니다.
- **설계**: 전달을 저장 컨슈머의 DB 커밋 뒤로 옮겼습니다. 대신 전달 지연이 DB 커밋 시간만큼 늘어나지만, 정합성이 속도보다 우선인 채팅 도메인에 맞는 트레이드오프입니다. (수정 전 `ec3429c` 유령 노출 50건 · 450전달 → 수정 후 **0건**)

### 2. 다중 서버 Fan-out & 재연결 보충 (`4,900/4,900건` · 누락 `398~400 → 0건`)

- **대안 비교**: 서버별 미수신 큐를 두면 노드 장애 · 확장 시 사용자별 버퍼 상태 관리가 복잡해집니다. 클라이언트가 마지막 수신 ID만 기억하고 재연결 시 `구독 복구 → 이후 구간 조회 → ID 중복 제거`를 수행하면 서버에 별도 상태를 두지 않아도 됩니다.
- **결과**: 서버 2대 · 50명 기준 **4,900건 3회 연속 누락 · 중복 · 순서 어긋남 0건**(중앙값 27\~31ms · p95 41\~51ms), 5초 단절 10명이 놓친 **398\~400건도 3회 연속 누락 0건**(겹친 10건 ID로 제거).

### 3. 채팅방 목록 조회: JOIN FETCH 중복 조회 제거 (`10,000행 → 100행`, `48.3ms → 13.5ms`)

- **원인**: 초기에는 쿼리 횟수(N+1) 문제로 추정했으나, 실측 결과 `JOIN FETCH` 1문이 방 50개 × 멤버 200명(10,000행)을 전부 읽어 오는 **읽기량 폭증**이 원인이었습니다.
- **설계**: 목록 DTO(6컬럼) + 최근 메시지 IN 배치 1문으로 나누고(1:1 방만 상대 닉네임 조회), 반복 조회는 Redis 캐시(커밋 이후 영향 사용자만 선택 무효화)로 처리했습니다.

| 코드 | SQL 문 | DB 반환 행 | 첫 조회 중앙값 | 두 번째 조회 |
|---|---:|---:|---:|---:|
| 2월 코드 (`787781c`) | 1문 | 10,000행 | 48.3ms | 1문 · 49.4ms |
| 측정 전 코드 (`c701e8d`) | 3문 | 10,050행 | 26.6ms | 0문 · 7.5ms |
| **현재 코드** | **2문 (방 수 무관)** | **100행** | **13.5ms** | **0문 · 8.1ms** |

<details>
<summary>측정 환경 및 원본 근거 파일 (2026-12-01)</summary>

- **환경**: Apple M4 · 16GB · Docker Desktop (앱 2대 · PostgreSQL · Kafka 각 CPU 2 · 2GB, Redis CPU 1 · 512MB) · 워밍업 1회 + 본측정 3회
- **근거**: [`persist-order/summary.json`](docs/evidence/2026-12-01-persist-order/summary.json) · [`fanout/summary.json`](docs/evidence/2026-12-01-fanout/summary.json) · [`reconnect/summary.json`](docs/evidence/2026-12-01-reconnect/summary.json) · [`room-list/summary.json`](docs/evidence/2026-12-01-room-list/summary.json)

</details>

## 코드 읽기 지도 (Start Here)

| 관심 주제 | 핵심 파일 | 확인할 내용 |
|---|---|---|
| 저장 후 발행 컨슈머 | [`consumer/MessagePersistenceConsumer.java`](src/main/java/com/realtime/chat/consumer/MessagePersistenceConsumer.java) · [`service/MessagePersistenceService.java`](src/main/java/com/realtime/chat/service/MessagePersistenceService.java) | DB 커밋 성공 뒤에만 Redis 발행 · 실패 시 ACK 보류 |
| 교차 노드 Pub/Sub | [`service/RedisPubSubService.java`](src/main/java/com/realtime/chat/service/RedisPubSubService.java) | 서버 2대 브로드캐스트 및 payload 기반 목적지 라우팅 |
| 목록 DTO · 선택 무효화 | [`service/ChatRoomService.java`](src/main/java/com/realtime/chat/service/ChatRoomService.java) · [`repository/ChatRoomRepository.java`](src/main/java/com/realtime/chat/repository/ChatRoomRepository.java) | 10,000행→100행 조회 분리 및 Redis 캐시 선택 무효화 |
| 단절 보충 · 커서 조회 | [`service/MessageService.java`](src/main/java/com/realtime/chat/service/MessageService.java) · [`controller/MessageController.java`](src/main/java/com/realtime/chat/controller/MessageController.java) | 마지막 수신 ID 이후 보충 동기화 및 커서 페이징 |
| 쿼리 수 고정 테스트 | [`ChatRoomListQueryCountIntegrationTest.java`](src/test/java/com/realtime/chat/ChatRoomListQueryCountIntegrationTest.java) | 방 개수와 무관하게 SQL 문 수 고정 검증 |

## 실행 및 검증

```sh
# 1. 기본 서비스 실행 (http://localhost:4178 · 브라우저 2창으로 실시간 확인)
python3 scripts/init-service-env.py
docker compose --env-file .env.service -p chat-service -f compose.service.yml up -d --build --wait

# 2. 단위 · 통합 테스트
./gradlew test

# 3. 서버 2대 정합성 · Fan-out 시나리오 재현 (Node 22 필요)
scripts/bench/run-story.sh docs/evidence/<새 폴더> fanout
scripts/bench/run-story.sh docs/evidence/<새 폴더> persist-order ec3429c
```

## 한계 및 문서

- 단일 장비 로컬 컨테이너(50명 · 100~120건) 측정이며, 운영 네트워크 지연 · 장기 지속 부하 · 브로커 강제 종료 상황은 포함하지 않았습니다.
- **상세 문서**: [서비스 · 코드 안내](docs/SERVICE_GUIDE.md) · [구조 설명](docs/ARCHITECTURE.md) · [Redis 구성의 한계](docs/REDIS_LIMITATIONS.md) · [검증 기록](docs/VERIFICATION.md) · [예전 측정 기록](docs/PERF_RESULT.md) · [이미지 출처](docs/assets/README.md)
