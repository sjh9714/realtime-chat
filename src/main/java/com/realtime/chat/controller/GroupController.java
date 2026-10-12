package com.realtime.chat.controller;

import com.realtime.chat.common.BusinessException;
import com.realtime.chat.dto.*;
import com.realtime.chat.service.group.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.UUID;

@RestController
@Profile("service")
@RequiredArgsConstructor
@RequestMapping("/api")
public class GroupController {
  private final GroupService groups;
  private final GroupMessageService messages;
  public record Transfer(@NotNull Long userId) {}

  @PostMapping("/rooms/group") @ResponseStatus(HttpStatus.CREATED)
  public GroupRoomView create(@AuthenticationPrincipal Long user, @Valid @RequestBody CreateGroupRoomRequest request) { return groups.create(user, request); }
  @PostMapping("/rooms/direct") @ResponseStatus(HttpStatus.CREATED)
  public GroupRoomView direct(@AuthenticationPrincipal Long user, @Valid @RequestBody CreateDirectRoomRequest request) { return groups.direct(user, request.getTargetUserId()); }
  @GetMapping("/rooms") public List<ChatRoomListResponse> list(@AuthenticationPrincipal Long user) { return groups.list(user); }
  @GetMapping("/rooms/{id}") public GroupRoomView detail(@AuthenticationPrincipal Long user, @PathVariable Long id) { return groups.detail(user, id); }
  @PostMapping("/rooms/{id}/join") public void legacyJoin() { throw new BusinessException(HttpStatus.FORBIDDEN, "방 번호로 참여할 수 없습니다. 방장의 초대 링크를 사용해주세요."); }
  @PostMapping("/rooms/{id}/invitations") @ResponseStatus(HttpStatus.CREATED)
  public GroupService.IssuedInvitation issue(@AuthenticationPrincipal Long user, @PathVariable Long id) { return groups.issue(user, id); }
  @DeleteMapping("/rooms/{id}/invitations") @ResponseStatus(HttpStatus.NO_CONTENT)
  public void revoke(@AuthenticationPrincipal Long user, @PathVariable Long id) { groups.revoke(user, id); }
  @GetMapping("/invitations/{token}") public GroupService.InvitationPreview preview(@AuthenticationPrincipal Long user, @PathVariable String token) { return groups.preview(user, token); }
  @PostMapping("/invitations/{token}/join") public GroupRoomView join(@AuthenticationPrincipal Long user, @PathVariable String token) { return groups.join(user, token); }
  @PostMapping("/rooms/{id}/owner") public GroupRoomView transfer(@AuthenticationPrincipal Long user, @PathVariable Long id, @Valid @RequestBody Transfer request) { return groups.transfer(user, id, request.userId()); }
  @DeleteMapping("/rooms/{id}/members/me") @ResponseStatus(HttpStatus.NO_CONTENT)
  public void leave(@AuthenticationPrincipal Long user, @PathVariable Long id) { groups.leave(user, id); }
  @DeleteMapping("/rooms/{id}/members/{member}") @ResponseStatus(HttpStatus.NO_CONTENT)
  public void kick(@AuthenticationPrincipal Long user, @PathVariable Long id, @PathVariable Long member) { groups.kick(user, id, member); }
  @GetMapping("/rooms/{id}/messages") public MessagePageResponse history(@AuthenticationPrincipal Long user, @PathVariable Long id, @RequestParam(required = false) Long cursor, @RequestParam(defaultValue = "30") int size) { return messages.history(user, id, cursor, size); }
  @GetMapping("/rooms/{id}/messages/sync") public MessageSyncResponse sync(@AuthenticationPrincipal Long user, @PathVariable Long id, @RequestParam(required = false) Long afterMessageId, @RequestParam(required = false) Integer limit) { return messages.sync(user, id, afterMessageId, limit); }
  @PostMapping("/rooms/{id}/messages") @ResponseStatus(HttpStatus.CREATED)
  public MessageResponse send(@AuthenticationPrincipal Long user, @PathVariable Long id, @Valid @RequestBody SendMessageRequest request) { return messages.send(user, id, request); }
  @GetMapping("/rooms/{id}/messages/status/{key}") public MessageResponse status(@AuthenticationPrincipal Long user, @PathVariable Long id, @PathVariable UUID key) { return messages.status(user, id, key); }
  @PostMapping("/rooms/{id}/read") public void read(@AuthenticationPrincipal Long user, @PathVariable Long id, @Valid @RequestBody ReadReceiptRequest request) { messages.read(user, id, request.getLastReadMessageId()); }
}
