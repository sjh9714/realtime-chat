import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Room } from '../types';

interface RoomSidebarProps {
  token: string;
  rooms: Room[];
  selectedRoomId: number | null;
  onSelectRoom: (roomId: number) => void;
  onCloseMobile: () => void;
}

export function RoomSidebar({
  token,
  rooms,
  selectedRoomId,
  onSelectRoom,
  onCloseMobile,
}: RoomSidebarProps) {
  const [groupName, setGroupName] = useState('');
  const [nickname, setNickname] = useState('');
  const queryClient = useQueryClient();
  const search = useQuery({
    queryKey: ['users', 'search', nickname],
    queryFn: () => api.searchUsers(token, nickname),
    enabled: nickname.trim().length >= 2,
    staleTime: 10_000,
  });
  const createRoom = useMutation({
    mutationFn: (targetUserId: number) => api.createDirectRoom(token, targetUserId),
    onSuccess: async (room) => {
      await queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onSelectRoom(room.id);
      setNickname('');
      onCloseMobile();
    },
  });

  const createGroup = useMutation({
    mutationFn: () => api.createGroup(token, groupName.trim()),
    onSuccess: async (room) => {
      await queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onSelectRoom(room.id);
      setGroupName('');
      onCloseMobile();
    },
  });

  const groupRooms = rooms.filter((room) => room.type === 'GROUP');
  const directRooms = rooms.filter((room) => room.type !== 'GROUP');

  const renderRoomButton = (room: Room) => (
    <button
      type="button"
      key={room.id}
      className={room.unreadCount > 0 ? 'has-unread' : undefined}
      aria-current={room.id === selectedRoomId ? 'page' : undefined}
      onClick={() => {
        onSelectRoom(room.id);
        onCloseMobile();
      }}
    >
      <span className="room-prefix" aria-hidden="true">
        {room.type === 'GROUP' ? <span className="room-hash">#</span> : <span className="room-presence-dot" />}
      </span>
      <span className="room-copy">
        <span className="room-title-row">
          <strong>{room.displayName}</strong>
        </span>
      </span>
      {room.unreadCount > 0 && (
        <span className="unread-count" aria-label={`읽지 않은 메시지 ${room.unreadCount}개`}>
          {room.unreadCount > 99 ? '99+' : room.unreadCount}
        </span>
      )}
    </button>
  );

  return (
    <aside className="room-sidebar" aria-label="대화 목록">
      <header className="sidebar-header">
        <p className="wordmark wordmark-small">
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M3 6.5h10.5m0 0-3-3m3 3-3 3" stroke="#E5E7EB" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M17 13.5H6.5m0 0 3-3m-3 3 3 3" stroke="#9CA3AF" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>Relay</span>
        </p>
        <button className="mobile-close" type="button" onClick={onCloseMobile} aria-label="대화 목록 닫기">
          닫기
        </button>
      </header>

      <div className="sidebar-controls">
        <form
          className="group-create"
          onSubmit={(event) => {
            event.preventDefault();
            if (groupName.trim()) createGroup.mutate();
          }}
        >
          <label className="sr-only" htmlFor="group-name">그룹 이름</label>
          <div className="group-create-row">
            <input
              id="group-name"
              value={groupName}
              onChange={(event) => setGroupName(event.target.value)}
              maxLength={100}
              placeholder="새 그룹 이름"
              required
            />
            <button type="submit" disabled={!groupName.trim() || createGroup.isPending}>
              {createGroup.isPending ? '생성 중' : '그룹 만들기'}
            </button>
          </div>
          {createGroup.error && <p className="form-error" role="alert">{createGroup.error.message}</p>}
        </form>

        <section className="user-search" aria-labelledby="user-search-heading">
          <label className="sr-only" id="user-search-heading" htmlFor="nickname-search">일대일 대화</label>
          <input
            id="nickname-search"
            type="search"
            placeholder="닉네임으로 대화 검색"
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
          />
          {nickname.trim().length >= 2 && (
            <div className="search-results" aria-live="polite">
              {search.isLoading && <p>사용자를 찾는 중…</p>}
              {search.data?.map((user) => (
                <button
                  type="button"
                  key={user.id}
                  onClick={() => createRoom.mutate(user.id)}
                  disabled={createRoom.isPending}
                >
                  <span className="avatar" aria-hidden="true">{user.nickname.slice(0, 1)}</span>
                  <span>{user.nickname}</span>
                  <span aria-hidden="true">대화 시작</span>
                </button>
              ))}
              {search.data?.length === 0 && <p>일치하는 닉네임이 없습니다.</p>}
              {search.error instanceof Error && <p role="alert">{search.error.message}</p>}
            </div>
          )}
        </section>
      </div>

      {createRoom.error && <p className="form-error sidebar-error" role="alert">{createRoom.error.message}</p>}

      <nav className="room-list" aria-label="내 채팅방">
        {rooms.length === 0 && <p className="empty-copy">그룹을 만들거나 초대 링크로 참여해 보세요.</p>}
        {groupRooms.length > 0 && (
          <div className="room-group-section">
            <p className="room-list-label">그룹 채널</p>
            {groupRooms.map(renderRoomButton)}
          </div>
        )}
        {directRooms.length > 0 && (
          <div className="room-group-section">
            <p className="room-list-label">다이렉트 메시지</p>
            {directRooms.map(renderRoomButton)}
          </div>
        )}
      </nav>
    </aside>
  );
}
