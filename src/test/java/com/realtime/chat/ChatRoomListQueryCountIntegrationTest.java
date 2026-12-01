package com.realtime.chat;

import static org.assertj.core.api.Assertions.assertThat;

import com.realtime.chat.domain.ChatRoom;
import com.realtime.chat.domain.Message;
import com.realtime.chat.domain.MessageType;
import com.realtime.chat.domain.User;
import com.realtime.chat.dto.ChatRoomListResponse;
import com.realtime.chat.dto.CreateGroupRoomRequest;
import com.realtime.chat.dto.SignupRequest;
import com.realtime.chat.repository.ChatRoomMemberRepository;
import com.realtime.chat.repository.ChatRoomRepository;
import com.realtime.chat.repository.MessageRepository;
import com.realtime.chat.repository.UserRepository;
import com.realtime.chat.service.AuthService;
import com.realtime.chat.service.ChatRoomService;
import jakarta.persistence.EntityManagerFactory;
import java.util.List;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;

/** 채팅방 목록 조회가 방 개수와 무관하게 같은 수의 SQL 문으로 끝나는지 센다. */
@TestPropertySource(properties = "spring.jpa.properties.hibernate.generate_statistics=true")
class ChatRoomListQueryCountIntegrationTest extends BaseIntegrationTest {

  @Autowired private AuthService authService;
  @Autowired private ChatRoomService chatRoomService;
  @Autowired private UserRepository userRepository;
  @Autowired private ChatRoomRepository chatRoomRepository;
  @Autowired private ChatRoomMemberRepository chatRoomMemberRepository;
  @Autowired private MessageRepository messageRepository;
  @Autowired private EntityManagerFactory entityManagerFactory;

  @BeforeEach
  void setUp() {
    messageRepository.deleteAll();
    chatRoomMemberRepository.deleteAll();
    chatRoomRepository.deleteAll();
    userRepository.deleteAll();
  }

  @Test
  @DisplayName("방이 10개든 50개든 목록 조회는 같은 수의 SQL 문을 쓴다")
  void roomListUsesTheSameNumberOfStatementsForTenAndFiftyRooms() {
    long forTen = statementsForRoomList(10);
    long forFifty = statementsForRoomList(50);

    assertThat(forFifty).isEqualTo(forTen);
    // 그룹 방만 있으면 방 목록과 방별 마지막 메시지를 각각 한 번에 읽는다.
    // 상대 이름 조회는 1:1 방이 있을 때만 한 번 더 나간다.
    assertThat(forTen).isEqualTo(2);
  }

  private long statementsForRoomList(int roomCount) {
    String tag = UUID.randomUUID().toString().substring(0, 8);
    Long viewerId = signup("viewer-" + tag);
    Long peerId = signup("peer-" + tag);
    User peer = userRepository.findById(peerId).orElseThrow();

    for (int i = 0; i < roomCount; i++) {
      CreateGroupRoomRequest request = new CreateGroupRoomRequest();
      ReflectionTestUtils.setField(request, "name", "room-" + tag + "-" + i);
      ReflectionTestUtils.setField(request, "memberIds", List.of(peerId));
      Long roomId = chatRoomService.createGroupRoom(viewerId, request).getId();
      ChatRoom room = chatRoomRepository.findById(roomId).orElseThrow();
      messageRepository.save(new Message(UUID.randomUUID(), room, peer, "hello " + i, MessageType.TEXT));
    }

    Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
    statistics.clear();
    // 사용자마다 처음 부르는 조회라 캐시에 없다. DB 까지 간다.
    List<ChatRoomListResponse> rooms = chatRoomService.getMyRooms(viewerId);
    long statements = statistics.getPrepareStatementCount();

    assertThat(rooms).hasSize(roomCount);
    return statements;
  }

  private Long signup(String name) {
    SignupRequest request = new SignupRequest();
    ReflectionTestUtils.setField(request, "email", name + "@test.com");
    ReflectionTestUtils.setField(request, "password", "password123");
    ReflectionTestUtils.setField(request, "nickname", name);
    return authService.signup(request).getUserId();
  }
}
