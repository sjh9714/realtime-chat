package com.realtime.chat.repository;

import com.realtime.chat.domain.RoomInvitation;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;

public interface RoomInvitationRepository extends JpaRepository<RoomInvitation, Long> {
  Optional<RoomInvitation> findByTokenHash(String tokenHash);
  List<RoomInvitation> findByRoomIdAndRevokedAtIsNull(Long roomId);
}
