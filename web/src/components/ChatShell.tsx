import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuthStore } from '../stores/auth-store';
import { useChatStore } from '../stores/chat-store';
import { useChatSocket } from '../hooks/use-chat-socket';
import { Conversation } from './Conversation';
import { CommandPalette } from './CommandPalette';
import { RoomSidebar } from './RoomSidebar';
import { pendingInvite } from '../lib/invite';
import { InvitePreview } from './InvitePreview';

export function ChatShell() {
  const [mobileRoomsOpen, setMobileRoomsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  // ⌘K / Ctrl+K. 입력창에 있을 때도 열려야 한다. 방을 바꾸려고 손을 떼는 일이 없어야 하는 게
  // 이 기능의 요점이다.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const queryClient = useQueryClient();
  const session = useAuthStore((state) => state.session)!;
  const logout = useAuthStore((state) => state.logout);
  const selectedRoomId = useChatStore((state) => state.selectedRoomId);
  const selectRoom = useChatStore((state) => state.selectRoom);
  const connectionStatus = useChatStore((state) => state.connectionStatus);
  const connectionNotice = useChatStore((state) => state.connectionNotice);
  const clearChat = useChatStore((state) => state.clear);
  const me = useQuery({
    queryKey: ['me', session.userId],
    queryFn: () => api.me(session.token),
  });
  const rooms = useQuery({
    queryKey: ['rooms', session.userId],
    queryFn: () => api.rooms(session.token),
    refetchInterval: 30_000,
  });

  useEffect(() => {
    if (selectedRoomId === null && rooms.data?.length) selectRoom(rooms.data[0].id);
  }, [rooms.data, selectRoom, selectedRoomId]);

  const [invite, setInvite] = useState(pendingInvite);

  if (me.isLoading) {
    return <main className="loading-screen" id="main-content"><p>채팅 작업 공간을 여는 중…</p></main>;
  }
  if (me.error || !me.data) {
    return (
      <main className="loading-screen" id="main-content">
        <p role="alert">세션을 확인하지 못했습니다.</p>
        <button type="button" onClick={logout}>다시 로그인</button>
      </main>
    );
  }

  return (
    <>
      <CommandPalette
        open={paletteOpen}
        rooms={rooms.data ?? []}
        onSelectRoom={selectRoom}
        onClose={() => setPaletteOpen(false)}
      />
      <ConnectedChatShell
      token={session.token}
      currentUser={me.data}
      rooms={rooms.data ?? []}
      roomsError={rooms.error instanceof Error ? rooms.error.message : null}
      invitation={invite ? <InvitePreview token={session.token} invite={invite} onDone={id => {
        setInvite(null);
        if (id !== undefined) selectRoom(id);
      }} /> : null}
      selectedRoomId={selectedRoomId}
      selectRoom={selectRoom}
      connectionStatus={connectionStatus}
      connectionNotice={connectionNotice}
      mobileRoomsOpen={mobileRoomsOpen}
      setMobileRoomsOpen={setMobileRoomsOpen}
        onLogout={() => {
          clearChat();
          queryClient.clear();
          logout();
        }}
      />
    </>
  );
}

interface ConnectedChatShellProps {
  token: string;
  currentUser: { id: number; nickname: string };
  rooms: Awaited<ReturnType<typeof api.rooms>>;
  roomsError: string | null;
  invitation: React.ReactNode;
  selectedRoomId: number | null;
  selectRoom: (roomId: number | null) => void;
  connectionStatus: ReturnType<typeof useChatStore.getState>['connectionStatus'];
  connectionNotice: string | null;
  mobileRoomsOpen: boolean;
  setMobileRoomsOpen: (open: boolean) => void;
  onLogout: () => void;
}

function ConnectedChatShell({
  token,
  currentUser,
  rooms,
  roomsError,
  invitation,
  selectedRoomId,
  selectRoom,
  connectionStatus,
  connectionNotice,
  mobileRoomsOpen,
  setMobileRoomsOpen,
  onLogout,
}: ConnectedChatShellProps) {
  const { sendMessage, checkMessage, loadOlder } = useChatSocket({ token, currentUser, selectedRoomId });
  const selectedRoom = rooms.find((room) => room.id === selectedRoomId) ?? null;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">본문으로 바로가기</a>
      <div className={`sidebar-layer ${mobileRoomsOpen ? 'sidebar-open' : ''}`}>
        <RoomSidebar
          token={token}
          rooms={rooms}
          selectedRoomId={selectedRoomId}
          onSelectRoom={selectRoom}
          onCloseMobile={() => setMobileRoomsOpen(false)}
        />
      </div>
      {mobileRoomsOpen && (
        <button className="sidebar-scrim" type="button" aria-label="대화 목록 닫기" onClick={() => setMobileRoomsOpen(false)} />
      )}
      <section className="workspace">
        <div className="utility-bar">
          {/*
            사용자 id를 보여주지 않는다. 메신저에서 내 계정 번호는 알 이유가 없는 값이다.
            여기 있던 'How it stays correct' 서랍(DB transaction·optimistic 전송 설명)도
            지웠다. 제품 안에 제품 설명서를 넣지 않는다.
          */}
          <p>
            <strong>{currentUser.nickname}</strong>
          </p>
          <button type="button" onClick={onLogout}>로그아웃</button>
        </div>
        {/*
          알림 자리는 비어 있어도 항상 둔다.

          .workspace는 `48px auto minmax(0,1fr)` 3행 그리드다. 알림을 조건부로 그리면
          알림이 없을 때 대화가 세 번째 행이 아니라 두 번째 행(auto)에 들어가 내용 높이로
          줄어든다. 720px 화면에서 571px에서 끝나고 149px가 비어 있었다.
          자리를 고정해 대화가 언제나 마지막 행을 차지하게 한다.
        */}
        <div className="notice-slot">
          {connectionNotice && (
            <p className="connection-notice" role="status">{connectionNotice}</p>
          )}
          {roomsError && <p className="connection-notice notice-error" role="alert">{roomsError}</p>}
        </div>
        {invitation ?? (selectedRoom ? (
          <Conversation
            key={selectedRoom.id}
            token={token}
            currentUser={currentUser}
            room={selectedRoom}
            connectionStatus={connectionStatus}
            sendMessage={sendMessage}
            checkMessage={checkMessage}
            loadOlder={loadOlder}
            onOpenRooms={() => setMobileRoomsOpen(true)}
          />
        ) : (
          <main className="no-room" id="main-content">
            <button className="mobile-room-trigger" type="button" onClick={() => setMobileRoomsOpen(true)}>대화 목록</button>
            <p className="eyebrow">No conversation selected</p>
            <h1>대화를 선택하거나 새로 시작하세요.</h1>
            <p>그룹을 만들고 초대 링크를 나누거나, 받은 초대 링크로 참여하세요.</p>
          </main>
        ))}
      </section>
    </div>
  );
}
