package com.realtime.chat.domain;

import jakarta.persistence.*;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import lombok.AccessLevel;
import lombok.Getter;
import lombok.NoArgsConstructor;

@Entity
@Table(name = "chat_rooms")
@Getter
@NoArgsConstructor(access = AccessLevel.PROTECTED)
public class ChatRoom {

  @Id
  @GeneratedValue(strategy = GenerationType.IDENTITY)
  private Long id;

  @Column(length = 100)
  private String name;

  @Enumerated(EnumType.STRING)
  @Column(nullable = false, length = 20)
  private RoomType type;

  @ManyToOne(fetch = FetchType.LAZY)
  @JoinColumn(name = "created_by", nullable = false)
  private User createdBy;

  @Column(nullable = false, updatable = false)
  private LocalDateTime createdAt;

  @OneToMany(mappedBy = "chatRoom", cascade = CascadeType.ALL, orphanRemoval = true)
  private List<ChatRoomMember> members = new ArrayList<>();

  @ManyToOne(fetch = FetchType.LAZY)
  @JoinColumn(name = "owner_id")
  private User owner;

  @Column(name = "closed_at")
  private LocalDateTime closedAt;

  public void transferOwner(User owner) { this.owner = owner; }
  public void close() { this.closedAt = LocalDateTime.now(); }
  public boolean isClosed() { return closedAt != null; }
  public void removeMember(Long userId) { this.members.removeIf(m -> m.getUser().getId().equals(userId)); }

  public ChatRoom(String name, RoomType type, User createdBy) {
    this.name = name;
    this.type = type;
    this.createdBy = createdBy;
    this.owner = createdBy;
  }

  @PrePersist
  protected void onCreate() {
    this.createdAt = LocalDateTime.now();
  }

  public void addMember(User user) {
    ChatRoomMember member = new ChatRoomMember(this, user);
    this.members.add(member);
  }
}
