package com.realtime.chat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.realtime.chat.domain.User;
import com.realtime.chat.repository.UserRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.containers.PostgreSQLContainer;

import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureMockMvc
@ActiveProfiles({"test", "service"})
class ServiceGroupIntegrationTest {
  static final PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:16-alpine");
  static { postgres.start(); }
  @DynamicPropertySource static void database(DynamicPropertyRegistry r) {
    r.add("spring.datasource.url", postgres::getJdbcUrl);
    r.add("spring.datasource.username", postgres::getUsername);
    r.add("spring.datasource.password", postgres::getPassword);
  }
  @Autowired MockMvc mvc;
  @Autowired ObjectMapper json;
  @Autowired UserRepository users;
  @Autowired JdbcTemplate sql;
  Long owner, member, stranger;

  @BeforeEach void accounts() {
    owner = account("방장"); member = account("팀원"); stranger = account("외부인");
  }
  Long account(String name) { return users.save(new User(UUID.randomUUID() + "@example.com", "unused", name)).getId(); }
  JsonNode call(Long who, MockHttpServletRequestBuilder request, Object body, int expected) throws Exception {
    request.with(authentication(new UsernamePasswordAuthenticationToken(who, null, List.of())));
    if (body != null) request.contentType("application/json").content(json.writeValueAsBytes(body));
    String response = mvc.perform(request).andExpect(status().is(expected)).andReturn().getResponse().getContentAsString();
    return response.isBlank() ? json.nullNode() : json.readTree(response);
  }
  long room() throws Exception { return call(owner, post("/api/rooms/group"), Map.of("name", "스터디"), 201).path("id").asLong(); }
  String invite(long id) throws Exception { return call(owner, post("/api/rooms/{id}/invitations", id), null, 201).path("token").asText(); }
  void join(Long user, String token) throws Exception { call(user, post("/api/invitations/{token}/join", token), null, 200); }
  JsonNode send(Long user, long room, UUID key, String content) throws Exception {
    return call(user, post("/api/rooms/{id}/messages", room), Map.of("roomId", room, "clientMessageId", key, "content", content, "type", "TEXT"), 201);
  }

  @org.springframework.boot.test.web.server.LocalServerPort int port;
  @Autowired com.realtime.chat.common.JwtTokenProvider tokens;

  @Test void databaseSaveIsAcknowledgedAndKickingClosesExistingWebsocket() throws Exception {
    long room = room(); join(member, invite(room));
    var received = new LinkedBlockingQueue<String>();
    var errors = new LinkedBlockingQueue<String>();
    var client = new org.springframework.web.socket.messaging.WebSocketStompClient(new org.springframework.web.socket.client.standard.StandardWebSocketClient());
    client.setMessageConverter(new org.springframework.messaging.converter.MappingJackson2MessageConverter());
    var headers = new org.springframework.messaging.simp.stomp.StompHeaders();
    headers.add("Authorization", "Bearer " + tokens.createToken(member, "member@example.com"));
    var handler = new org.springframework.messaging.simp.stomp.StompSessionHandlerAdapter() {
      @Override public void handleTransportError(org.springframework.messaging.simp.stomp.StompSession session, Throwable ex) { errors.add(ex.getClass().getSimpleName()); }
      @Override public java.lang.reflect.Type getPayloadType(org.springframework.messaging.simp.stomp.StompHeaders headers) { return Map.class; }
      @Override public void handleFrame(org.springframework.messaging.simp.stomp.StompHeaders headers, Object payload) { errors.add(String.valueOf(payload)); }
    };
    var session = client.connectAsync("ws://localhost:" + port + "/ws", new org.springframework.web.socket.WebSocketHttpHeaders(), headers, handler).get(5, TimeUnit.SECONDS);
    try {
      session.subscribe("/topic/room." + room, frames(received));
      session.subscribe("/user/queue/messages/persisted", frames(received));
      org.awaitility.Awaitility.await().atMost(5, TimeUnit.SECONDS).untilAsserted(() -> {
        send(owner, room, UUID.randomUUID(), "연결 확인");
        assertThat(received.poll(150, TimeUnit.MILLISECONDS)).isNotNull();
      });
      received.clear();
      UUID key = UUID.randomUUID();
      var sendHeaders = new org.springframework.messaging.simp.stomp.StompHeaders();
      sendHeaders.setDestination("/app/chat.send");
      sendHeaders.setContentType(org.springframework.http.MediaType.APPLICATION_JSON);
      session.send(sendHeaders, Map.of("roomId", room, "clientMessageId", key, "content", "소켓 전송", "type", "TEXT"));
      org.awaitility.Awaitility.await().atMost(5, TimeUnit.SECONDS).untilAsserted(() -> assertThat(received).anySatisfy(text -> {
        assertThat(text).contains(key.toString()).contains("PERSISTED");
      }));
      assertThat(sql.queryForObject("select count(*) from messages where client_message_id = ?", Integer.class, key)).isEqualTo(1);
      call(owner, delete("/api/rooms/{id}/members/{member}", room, member), null, 204);
      org.awaitility.Awaitility.await().atMost(5, TimeUnit.SECONDS).until(() -> !session.isConnected() || !errors.isEmpty());
      received.clear();
      send(owner, room, UUID.randomUUID(), "강퇴 후 비공개 논의");
      assertThat(received.poll(300, TimeUnit.MILLISECONDS)).isNull();
      call(member, get("/api/rooms/{id}/messages", room), null, 403);
    } finally { if (session.isConnected()) session.disconnect(); client.stop(); }
  }

  org.springframework.messaging.simp.stomp.StompFrameHandler frames(BlockingQueue<String> values) {
    return new org.springframework.messaging.simp.stomp.StompFrameHandler() {
      public java.lang.reflect.Type getPayloadType(org.springframework.messaging.simp.stomp.StompHeaders headers) { return Map.class; }
      public void handleFrame(org.springframework.messaging.simp.stomp.StompHeaders headers, Object payload) { values.add(String.valueOf(payload)); }
    };
  }

  @Test void ownerInvitesMemberWhoCanReadEarlierMessagesAndJoinIdempotently() throws Exception {
    long room = room();
    send(owner, room, UUID.randomUUID(), "참여 전 논의");
    call(member, post("/api/rooms/{id}/join", room), null, 403);
    call(owner, post("/api/rooms/group"), Map.of("name", "임의 초대", "memberIds", List.of(member)), 400);
    String token = invite(room);
    var preview = call(member, get("/api/invitations/{token}", token), null, 200);
    assertThat(preview.path("historyPolicy").asText()).isEqualTo("ALL_HISTORY");
    join(member, token); join(member, token);
    assertThat(call(member, get("/api/rooms/{id}", room), null, 200).path("members")).hasSize(2);
    assertThat(call(member, get("/api/rooms/{id}/messages", room), null, 200).path("messages").get(0).path("content").asText()).isEqualTo("참여 전 논의");
  }

  @Test void expiredRevokedAndNonOwnerInvitationsAreRejected() throws Exception {
    long room = room();
    call(stranger, post("/api/rooms/{id}/invitations", room), null, 403);
    String first = invite(room);
    call(owner, delete("/api/rooms/{id}/invitations", room), null, 204);
    call(member, post("/api/invitations/{token}/join", first), null, 410);
    String second = invite(room);
    sql.update("update room_invitations set expires_at = current_timestamp - interval '1 day' where room_id = ?", room);
    call(member, get("/api/invitations/{token}", second), null, 410);
  }

  @Test void transferLeaveKickAndClosingTheLastMembershipKeepMessagesButRevokeAccess() throws Exception {
    long room = room(); String token = invite(room); join(member, token);
    send(owner, room, UUID.randomUUID(), "보존할 논의");
    call(owner, delete("/api/rooms/{id}/members/me", room), null, 409);
    call(member, post("/api/rooms/{id}/owner", room), Map.of("userId", stranger), 403);
    call(owner, post("/api/rooms/{id}/owner", room), Map.of("userId", member), 200);
    call(owner, delete("/api/rooms/{id}/members/me", room), null, 204);
    call(owner, get("/api/rooms/{id}/messages", room), null, 403);
    call(owner, get("/api/rooms/{id}/messages/sync", room), null, 403);
    call(owner, post("/api/rooms/{id}/messages", room), Map.of("roomId", room, "clientMessageId", UUID.randomUUID(), "content", "금지", "type", "TEXT"), 403);
    call(member, delete("/api/rooms/{id}/members/me", room), null, 204);
    call(stranger, post("/api/invitations/{token}/join", token), null, 410);
    assertThat(sql.queryForObject("select count(*) from messages where room_id = ?", Integer.class, room)).isEqualTo(1);
    assertThat(sql.queryForObject("select closed_at is not null from chat_rooms where id = ?", Boolean.class, room)).isTrue();
  }

  @Test void kickedMemberNeedsANewInvitationAndCannotLookUpSavedMessage() throws Exception {
    long room = room(); String first = invite(room); join(member, first);
    UUID key = UUID.randomUUID(); send(member, room, key, "이전 메시지");
    call(owner, delete("/api/rooms/{id}/members/{member}", room, member), null, 204);
    call(member, get("/api/rooms/{id}/messages/status/{key}", room, key), null, 403);
    call(member, post("/api/invitations/{token}/join", first), null, 403);
    join(member, invite(room));
  }

  @Test void duplicateMessageHasOneRowWhileReusingKeyWithDifferentPayloadConflicts() throws Exception {
    long room = room(); UUID key = UUID.randomUUID();
    var first = send(owner, room, key, "논의"); var retry = send(owner, room, key, "논의");
    assertThat(first.path("id")).isEqualTo(retry.path("id"));
    assertThat(first.path("status").asText()).isEqualTo("PERSISTED");
    call(owner, post("/api/rooms/{id}/messages", room), Map.of("roomId", room, "clientMessageId", key, "content", "다른 내용", "type", "TEXT"), 409);
    long other = room();
    call(owner, post("/api/rooms/{id}/messages", other), Map.of("roomId", other, "clientMessageId", key, "content", "논의", "type", "TEXT"), 409);
    assertThat(call(owner, get("/api/rooms/{id}/messages/status/{key}", room, key), null, 200).path("id")).isEqualTo(first.path("id"));
    assertThat(sql.queryForObject("select count(*) from messages where sender_id = ? and client_message_id = ?", Integer.class, owner, key)).isEqualTo(1);
  }

  @Test void concurrentSendsHaveStableHistoryAcrossMultipleRecoveryPages() throws Exception {
    long room = room(); String token = invite(room); join(member, token);
    var start = new CountDownLatch(1);
    try (var pool = Executors.newFixedThreadPool(8)) {
      List<Future<JsonNode>> tasks = new ArrayList<>();
      for (int i = 0; i < 16; i++) {
        final int index = i;
        tasks.add(pool.submit(() -> { start.await(); return send(index % 2 == 0 ? owner : member, room, UUID.randomUUID(), "메시지 " + index); }));
      }
      start.countDown(); for (var task : tasks) task.get(15, TimeUnit.SECONDS);
    }
    long after = 0; Set<Long> seen = new HashSet<>();
    while (true) {
      var page = call(member, get("/api/rooms/{id}/messages/sync", room).param("afterMessageId", Long.toString(after)).param("limit", "3"), null, 200);
      for (var message : page.path("messages")) { long id = message.path("id").asLong(); assertThat(id).isGreaterThan(after); seen.add(id); after = id; }
      if (!page.path("hasMore").asBoolean()) break;
    }
    assertThat(seen).hasSize(16);
    call(member, get("/api/rooms/{id}/messages", room).param("size", "0"), null, 400);
  }
  @Autowired org.springframework.transaction.PlatformTransactionManager transactions;
  @Autowired com.realtime.chat.service.group.GroupMessageService writer;

  @Test void secondWriterCannotAllocateAnIdBeforeTheFirstTransactionCommits() throws Exception {
    long room = room();
    var stored = new CountDownLatch(1); var release = new CountDownLatch(1);
    var request = json.readValue(json.writeValueAsString(Map.of("roomId", room, "clientMessageId", UUID.randomUUID(), "content", "먼저 저장", "type", "TEXT")), com.realtime.chat.dto.SendMessageRequest.class);
    try (var pool = Executors.newFixedThreadPool(2)) {
      Future<Long> first = pool.submit(() -> new org.springframework.transaction.support.TransactionTemplate(transactions).execute(tx -> {
        long id = writer.send(owner, room, request).getId();
        stored.countDown();
        try { if (!release.await(5, TimeUnit.SECONDS)) throw new IllegalStateException("test release timed out"); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException(e); }
        return id;
      }));
      assertThat(stored.await(5, TimeUnit.SECONDS)).isTrue();
      Future<JsonNode> second = pool.submit(() -> send(owner, room, UUID.randomUUID(), "다음 저장"));
      try { org.junit.jupiter.api.Assertions.assertThrows(TimeoutException.class, () -> second.get(200, TimeUnit.MILLISECONDS)); }
      finally { release.countDown(); }
      long firstId = first.get(5, TimeUnit.SECONDS);
      assertThat(second.get(5, TimeUnit.SECONDS).path("id").asLong()).isGreaterThan(firstId);
      var history = call(owner, get("/api/rooms/{id}/messages/sync", room).param("afterMessageId", "0"), null, 200);
      assertThat(history.path("messages")).hasSize(2);
      assertThat(history.path("messages").get(0).path("id").asLong()).isEqualTo(firstId);
    } finally { release.countDown(); }
  }

  @Test void malformedAndMissingMessageIdentifiersAreClientErrors() throws Exception {
    long room = room();
    call(owner, post("/api/rooms/{id}/messages", room), Map.of("roomId", room, "content", "식별값 누락", "type", "TEXT"), 400);
    call(owner, post("/api/rooms/{id}/messages", room), Map.of("roomId", room, "clientMessageId", "invalid", "content", "잘못된 값", "type", "TEXT"), 400);
    call(owner, get("/api/rooms/{id}/messages/status/invalid", room), null, 400);
    call(stranger, get("/api/rooms/{id}/members/online", room), null, 403);
  }

}
