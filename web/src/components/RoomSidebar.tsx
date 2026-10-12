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

/**
 * 대화 목록의 시각.
 *
 * 시각만 찍으면 어제 온 메시지와 오늘 온 메시지가 똑같이 "오전 09:14"로 보인다.
 * 며칠치 대화가 쌓인 목록에서는 며칠 전 것인지가 시·분보다 먼저 필요하다.
 */
function roomTime(room: Room) {
  const value = room.lastMessageAt ?? room.createdAt;
  const at = new Date(value);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const daysAgo = Math.floor((startOfToday.getTime() - at.getTime()) / 86_400_000) + 1;

  if (daysAgo <= 0) {
    return new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit' }).format(at);
  }
  if (daysAgo === 1) return '어제';
  return new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric' }).format(at);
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
    onSuccess: async room => {
      await queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onSelectRoom(room.id);
      setGroupName('');
      onCloseMobile();
    },
  });

  return (
    <aside className="room-sidebar" aria-label="대화 목록">
      <header className="sidebar-header">
        <div>
          {/* 이름만 남긴다. 사이드바에 제품 설명("저장 경계를 확인하는 채팅")을 적지 않는다 */}
          <p className="wordmark wordmark-small">Relay</p>
        </div>
        <button className="mobile-close" type="button" onClick={onCloseMobile} aria-label="대화 목록 닫기">
          닫기
        </button>
      </header>

      <form className="group-create" onSubmit={event => { event.preventDefault(); if (groupName.trim()) createGroup.mutate(); }}>
        <label htmlFor="group-name">그룹 이름</label>
        <input id="group-name" value={groupName} onChange={event => setGroupName(event.target.value)} maxLength={100} placeholder="예: 화요일 백엔드 스터디" required />
        <button type="submit" disabled={!groupName.trim() || createGroup.isPending}>{createGroup.isPending ? '만드는 중…' : '그룹 만들기'}</button>
        {createGroup.error && <p className="form-error" role="alert">{createGroup.error.message}</p>}
      </form>
      <section className="user-search" aria-labelledby="user-search-heading">
        <label id="user-search-heading" htmlFor="nickname-search">일대일 대화</label>
        <input
          id="nickname-search"
          type="search"
          placeholder="닉네임 두 글자 이상"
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

      {createRoom.error && <p className="form-error" role="alert">{createRoom.error.message}</p>}
      <nav className="room-list" aria-label="내 채팅방">
        <p className="room-list-label">대화 {rooms.length}</p>
        {rooms.length === 0 && <p className="empty-copy">그룹을 만들거나 초대 링크로 참여해 보세요.</p>}
        {rooms.map((room) => (
          <button
            type="button"
            key={room.id}
            aria-current={room.id === selectedRoomId ? 'page' : undefined}
            onClick={() => {
              onSelectRoom(room.id);
              onCloseMobile();
            }}
          >
            <span className="avatar" aria-hidden="true">{room.displayName.slice(0, 1)}</span>
            <span className="room-copy">
              <span className="room-title-row">
                <strong>{room.displayName}</strong>
                <time dateTime={room.lastMessageAt ?? room.createdAt}>{roomTime(room)}</time>
              </span>
              <span className="room-preview">
                {room.lastMessageContent ?? `${room.memberCount}명이 참여 중입니다.`}
              </span>
            </span>
            {room.unreadCount > 0 && (
              <span className="unread-count" aria-label={`읽지 않은 메시지 ${room.unreadCount}개`}>
                {room.unreadCount > 99 ? '99+' : room.unreadCount}
              </span>
            )}
          </button>
        ))}
      </nav>
    </aside>
  );
}
