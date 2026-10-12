package com.realtime.chat.service.group;

import com.realtime.chat.common.BusinessException;
import com.realtime.chat.domain.*;
import com.realtime.chat.dto.*;
import com.realtime.chat.repository.*;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.*;

@Service
@Profile("service")
@RequiredArgsConstructor
@Transactional(readOnly = true)
public class GroupService {
  private final ChatRoomRepository rooms;
  private final ChatRoomMemberRepository members;
  private final MessageRepository messages;
  private final UserRepository users;
  private final RoomInvitationRepository invitations;
  private final JdbcTemplate sql;
  private final ApplicationEventPublisher events;
  private static final SecureRandom RANDOM = new SecureRandom();

  @Transactional
  public GroupRoomView create(Long userId, CreateGroupRoomRequest request) {
    if (request.getMemberIds() != null && !request.getMemberIds().isEmpty()) throw error(HttpStatus.BAD_REQUEST, "그룹 구성원은 초대 링크로 직접 참여해야 합니다.");
    User owner = user(userId);
    ChatRoom room = new ChatRoom(request.getName().trim(), RoomType.GROUP, owner);
    room.addMember(owner);
    return GroupRoomView.from(rooms.save(room));
  }

  @Transactional
  public GroupRoomView direct(Long userId, Long targetId) {
    if (userId.equals(targetId)) throw error(HttpStatus.BAD_REQUEST, "다른 사용자를 선택해주세요.");
    // Existing direct conversations remain accessible. Group membership uses invitations only.
    return rooms.findDirectRoomByUsers(RoomType.DIRECT, userId, targetId).map(GroupRoomView::from).orElseGet(() -> {
      User current = user(userId); User target = user(targetId);
      ChatRoom room = new ChatRoom(null, RoomType.DIRECT, current);
      room.addMember(current); room.addMember(target);
      return GroupRoomView.from(rooms.save(room));
    });
  }

  public List<ChatRoomListResponse> list(Long userId) {
    var result = rooms.findAllWithMemberInfoByUserId(userId);
    if (result.isEmpty()) return result;
    var ids = result.stream().map(ChatRoomListResponse::getId).toList();
    Map<Long, String> peers = new HashMap<>();
    members.findOtherMemberNicknames(ids, userId).forEach(row -> peers.putIfAbsent(((Number) row[0]).longValue(), (String) row[1]));
    Map<Long, Message> latest = new HashMap<>();
    messages.findLatestByRoomIds(ids).forEach(m -> latest.put(m.getChatRoom().getId(), m));
    return result.stream().map(r -> r.enrich(r.getType() == RoomType.DIRECT ? peers.getOrDefault(r.getId(), "일대일 대화") : r.getName(), latest.get(r.getId())))
        .sorted(Comparator.comparing((ChatRoomListResponse r) -> r.getLastMessageAt() == null ? r.getCreatedAt() : r.getLastMessageAt()).reversed().thenComparing(ChatRoomListResponse::getId, Comparator.reverseOrder())).toList();
  }

  @Transactional
  public GroupRoomView detail(Long userId, Long roomId) { return GroupRoomView.from(memberRoom(userId, roomId, false)); }

  @Transactional
  public ChatRoom memberRoom(Long userId, Long roomId, boolean write) {
    ChatRoom room = (write ? rooms.findByIdForUpdate(roomId) : rooms.findByIdForShare(roomId))
        .orElseThrow(() -> error(HttpStatus.NOT_FOUND, "대화방을 찾을 수 없습니다."));
    if (room.isClosed() || !members.existsByChatRoomIdAndUserId(roomId, userId)) throw error(HttpStatus.FORBIDDEN, "참여 중인 구성원만 접근할 수 있습니다.");
    return room;
  }

  private ChatRoom ownerRoom(Long owner, Long id) {
    ChatRoom room = memberRoom(owner, id, true);
    if (room.getType() != RoomType.GROUP || room.getOwner() == null || !room.getOwner().getId().equals(owner)) throw error(HttpStatus.FORBIDDEN, "방장만 그룹을 관리할 수 있습니다.");
    return room;
  }

  public record IssuedInvitation(String token, OffsetDateTime expiresAt) {}
  public record InvitationPreview(Long roomId, String name, int memberCount, String historyPolicy, OffsetDateTime expiresAt, boolean alreadyMember) {}

  @Transactional
  public IssuedInvitation issue(Long owner, Long roomId) {
    ChatRoom room = ownerRoom(owner, roomId);
    invitations.findByRoomIdAndRevokedAtIsNull(roomId).forEach(RoomInvitation::revoke);
    byte[] secret = new byte[32]; RANDOM.nextBytes(secret);
    String token = Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
    var invite = invitations.save(new RoomInvitation(room, hash(token)));
    return new IssuedInvitation(token, invite.getExpiresAt().atZone(ZoneId.systemDefault()).toOffsetDateTime());
  }

  @Transactional
  public void revoke(Long owner, Long roomId) {
    ownerRoom(owner, roomId);
    invitations.findByRoomIdAndRevokedAtIsNull(roomId).forEach(RoomInvitation::revoke);
  }

  public InvitationPreview preview(Long userId, String token) {
    RoomInvitation invite = invitation(token);
    var room = invite.getRoom();
    return new InvitationPreview(room.getId(), room.getName(), room.getMembers().size(), "ALL_HISTORY", invite.getExpiresAt().atZone(ZoneId.systemDefault()).toOffsetDateTime(), members.existsByChatRoomIdAndUserId(room.getId(), userId));
  }

  @Transactional
  public GroupRoomView join(Long userId, String token) {
    RoomInvitation found = invitations.findByTokenHash(hash(token)).orElseThrow(() -> error(HttpStatus.GONE, "초대가 만료되었거나 폐기되었습니다."));
    Long roomId = found.getRoom().getId();
    ChatRoom room = rooms.findByIdForUpdate(roomId).orElseThrow();
    // The row read before the room lock may be stale after a concurrent revoke.
    // Re-read invitation state from the DB after acquiring the common room lock.
    boolean valid = Boolean.TRUE.equals(sql.queryForObject("select revoked_at is null and expires_at > ? from room_invitations where id = ?", Boolean.class, LocalDateTime.now(), found.getId()));
    if (room.isClosed() || !valid) throw error(HttpStatus.GONE, "초대가 만료되었거나 폐기되었습니다.");
    if (members.existsByChatRoomIdAndUserId(roomId, userId)) return GroupRoomView.from(room);
    Integer kicked = sql.queryForObject("select count(*) from room_kicks where room_id = ? and user_id = ? and kicked_at >= ?", Integer.class, roomId, userId, found.getCreatedAt());
    if (kicked != null && kicked > 0) throw error(HttpStatus.FORBIDDEN, "내보내진 구성원은 방장이 새로 발급한 초대가 필요합니다.");
    room.addMember(user(userId));
    rooms.flush();
    return GroupRoomView.from(room);
  }

  @Transactional
  public GroupRoomView transfer(Long owner, Long roomId, Long nextOwner) {
    ChatRoom room = ownerRoom(owner, roomId);
    if (!members.existsByChatRoomIdAndUserId(roomId, nextOwner)) throw error(HttpStatus.BAD_REQUEST, "참여 중인 구성원에게만 방장을 넘길 수 있습니다.");
    room.transferOwner(user(nextOwner));
    return GroupRoomView.from(room);
  }

  @Transactional
  public void leave(Long userId, Long roomId) {
    ChatRoom room = memberRoom(userId, roomId, true);
    if (room.getType() != RoomType.GROUP) throw error(HttpStatus.BAD_REQUEST, "이번 버전의 퇴장은 그룹에서 지원합니다.");
    if (room.getOwner().getId().equals(userId) && room.getMembers().size() > 1) throw error(HttpStatus.CONFLICT, "다른 구성원에게 방장을 넘긴 뒤 퇴장해주세요.");
    room.removeMember(userId);
    if (room.getMembers().isEmpty()) {
      room.close(); invitations.findByRoomIdAndRevokedAtIsNull(roomId).forEach(RoomInvitation::revoke);
    }
    events.publishEvent(new MembershipChanged(roomId, userId));
  }

  @Transactional
  public void kick(Long owner, Long roomId, Long member) {
    ChatRoom room = ownerRoom(owner, roomId);
    if (owner.equals(member)) throw error(HttpStatus.BAD_REQUEST, "방장 본인은 퇴장 메뉴를 사용해주세요.");
    if (!members.existsByChatRoomIdAndUserId(roomId, member)) return;
    room.removeMember(member);
    sql.update("insert into room_kicks(room_id,user_id,kicked_at) values(?,?,?) on conflict(room_id,user_id) do update set kicked_at=excluded.kicked_at", roomId, member, LocalDateTime.now());
    events.publishEvent(new MembershipChanged(roomId, member));
  }

  private RoomInvitation invitation(String token) {
    var invite = invitations.findByTokenHash(hash(token)).orElseThrow(() -> error(HttpStatus.GONE, "초대가 만료되었거나 폐기되었습니다."));
    if (!invite.isValid(LocalDateTime.now())) throw error(HttpStatus.GONE, "초대가 만료되었거나 폐기되었습니다.");
    return invite;
  }
  private User user(Long id) { return users.findById(id).orElseThrow(() -> error(HttpStatus.NOT_FOUND, "사용자를 찾을 수 없습니다.")); }
  private String hash(String token) {
    if (token == null || !token.matches("[A-Za-z0-9_-]{43}")) throw error(HttpStatus.GONE, "올바른 초대 링크가 아닙니다.");
    try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8))); }
    catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
  }
  private BusinessException error(HttpStatus status, String message) { return new BusinessException(status, message); }
}
