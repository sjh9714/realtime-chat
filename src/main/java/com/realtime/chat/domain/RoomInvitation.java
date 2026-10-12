package com.realtime.chat.domain;

import jakarta.persistence.*;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;

@Entity
@Table(name = "room_invitations")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class RoomInvitation {
  @Id @GeneratedValue(strategy = GenerationType.IDENTITY) private Long id;
  @ManyToOne(fetch = FetchType.LAZY) @JoinColumn(name = "room_id", nullable = false) private ChatRoom room;
  @Column(nullable = false, unique = true, length = 64) private String tokenHash;
  @Column(nullable = false) private LocalDateTime createdAt;
  @Column(nullable = false) private LocalDateTime expiresAt;
  private LocalDateTime revokedAt;

  public RoomInvitation(ChatRoom room, String hash) {
    this.room = room; tokenHash = hash;
    createdAt = LocalDateTime.now().truncatedTo(ChronoUnit.MICROS);
    expiresAt = createdAt.plusDays(7);
  }
  public void revoke() { if (revokedAt == null) revokedAt = LocalDateTime.now(); }
  public boolean isValid(LocalDateTime now) { return revokedAt == null && now.isBefore(expiresAt) && !room.isClosed(); }
}
