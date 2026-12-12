import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useChatStore } from '../stores/chat-store';
import type { ChatMessage, ConnectionStatus, Room, UserSummary } from '../types';
import { DeliveryBadge } from './DeliveryBadge';
import { GroupManagement } from './GroupManagement';

interface ConversationProps {
  token: string;
  currentUser: UserSummary;
  room: Room;
  connectionStatus: ConnectionStatus;
  sendMessage: (options: { content: string; clientMessageId?: string }) => void;
  onOpenRooms: () => void;
  checkMessage: (roomId: number, key: string) => Promise<void>;
  loadOlder: (roomId: number) => Promise<void>;
}

const EMPTY_MESSAGES: ChatMessage[] = [];
const EMPTY_USER_IDS: number[] = [];

function formatMessageTime(value: string) {
  return new Intl.DateTimeFormat('ko-KR', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

function formatDateDivider(value: string) {
  const date = new Date(value);
  const today = new Date();
  const days = Math.round(
    (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
      new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return '오늘';
  if (days === 1) return '어제';
  return new Intl.DateTimeFormat('ko-KR', {
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(date);
}

function sameDay(a: string, b: string) {
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate()
  );
}

function avatarTone(senderId: number, mine: boolean) {
  if (mine) return 'av-sky';
  return Math.abs(senderId) % 2 === 0 ? 'av-slate' : 'av-mint';
}

const GROUP_WINDOW_MS = 5 * 60 * 1000;

type Entry =
  | { kind: 'divider'; key: string; label: string }
  | { kind: 'message'; key: string; message: ChatMessage; head: boolean; tail: boolean };

function buildEntries(messages: ChatMessage[]): Entry[] {
  const entries: Entry[] = [];
  messages.forEach((message, index) => {
    const prev = messages[index - 1];
    const next = messages[index + 1];
    const newDay = !prev || !sameDay(prev.createdAt, message.createdAt);
    if (newDay) {
      entries.push({
        kind: 'divider',
        key: `divider-${message.id ?? message.clientMessageId}`,
        label: formatDateDivider(message.createdAt),
      });
    }

    const runsWith = (other: ChatMessage | undefined) =>
      !!other &&
      other.senderId === message.senderId &&
      sameDay(other.createdAt, message.createdAt) &&
      Math.abs(new Date(other.createdAt).getTime() - new Date(message.createdAt).getTime()) <
        GROUP_WINDOW_MS;

    entries.push({
      kind: 'message',
      key: String(message.id ?? message.clientMessageId),
      message,
      head: newDay || !runsWith(prev),
      tail: !runsWith(next) || message.status !== 'PERSISTED',
    });
  });
  return entries;
}

export function Conversation({
  token,
  currentUser,
  room,
  connectionStatus,
  sendMessage,
  onOpenRooms,
  checkMessage,
  loadOlder,
}: ConversationProps) {
  const [content, setContent] = useState('');
  const queryClient = useQueryClient();
  const [managing, setManaging] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [unseen, setUnseen] = useState(false);
  const followBottom = useRef(true);
  const anchor = useRef<{ key: string; top: number } | null>(null);
  const older = useChatStore((state) => state.olderByRoom[room.id]);
  const timelineRef = useRef<HTMLDivElement>(null);
  const messages = useChatStore((state) => state.messagesByRoom[room.id] ?? EMPTY_MESSAGES);
  const onlineIds = useChatStore((state) => state.onlineByRoom[room.id] ?? EMPTY_USER_IDS);
  const detail = useQuery({
    queryKey: ['room', room.id],
    queryFn: () => api.room(token, room.id),
    refetchInterval: 10000,
  });
  const markRead = useMutation({
    mutationFn: (messageId: number) => api.markRead(token, room.id, messageId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['rooms'] }),
  });
  const lastPersisted = [...messages].reverse().find((message) => message.id !== null);

  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    if (anchor.current) {
      const item = timeline.querySelector<HTMLElement>(`[data-message-key="${anchor.current.key}"]`);
      if (item) timeline.scrollTop += item.getBoundingClientRect().top - anchor.current.top;
      anchor.current = null;
    } else if (followBottom.current) {
      timeline.scrollTop = timeline.scrollHeight;
      setUnseen(false);
    } else {
      setUnseen(true);
    }
  }, [messages]);

  async function previous() {
    const timeline = timelineRef.current;
    if (!timeline || loadingOlder) return;
    const top = timeline.getBoundingClientRect().top;
    const visible = [...timeline.querySelectorAll<HTMLElement>('[data-message-key]')].find((item) => item.getBoundingClientRect().bottom > top);
    if (visible) anchor.current = { key: visible.dataset.messageKey!, top: visible.getBoundingClientRect().top };
    followBottom.current = false;
    setLoadingOlder(true);
    setHistoryError('');
    try {
      await loadOlder(room.id);
    } catch (error) {
      anchor.current = null;
      setHistoryError(error instanceof Error ? error.message : '이전 대화를 가져오지 못했습니다. 다시 시도해주세요.');
    } finally {
      setLoadingOlder(false);
    }
  }

  useEffect(() => {
    if (lastPersisted?.id && followBottom.current) markRead.mutate(lastPersisted.id);
  }, [lastPersisted?.id, room.id]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = content.trim();
    if (!trimmed) return;
    followBottom.current = true;
    sendMessage({ content: trimmed });
    setContent('');
  }

  function retry(message: ChatMessage) {
    sendMessage({ content: message.content, clientMessageId: message.clientMessageId });
  }

  return (
    <main className="conversation" id="main-content">
      <header className="conversation-header">
        <button className="mobile-room-trigger" type="button" onClick={onOpenRooms} aria-label="대화 목록 열기">
          대화
        </button>
        <div className="conversation-title-group">
          {room.type === 'GROUP' ? (
            <span className="conversation-hash" aria-hidden="true">#</span>
          ) : (
            <span className={`connection-dot connection-${connectionStatus.toLowerCase()}`} />
          )}
          <h1>{room.displayName}</h1>
          <p>
            {room.type === 'GROUP' && <span className={`connection-dot connection-${connectionStatus.toLowerCase()}`} />}
            {connectionStatus === 'ONLINE'
              ? `${onlineIds.length}명 온라인`
              : connectionStatus === 'CONNECTING'
                ? '연결 중'
                : '오프라인 · 재연결 중'}
          </p>
        </div>
        <p className="member-summary">
          {detail.data?.members.map((member) => member.nickname).join(', ') ?? '멤버 확인 중'}
        </p>
        {room.type === 'GROUP' && (
          <button className="invite-copy" type="button" onClick={() => setManaging(true)}>구성원 관리</button>
        )}
      </header>

      {managing && <GroupManagement token={token} roomId={room.id} userId={currentUser.id} onClose={() => setManaging(false)} />}
      <div
        className="message-timeline"
        ref={timelineRef}
        onScroll={() => {
          const element = timelineRef.current!;
          const wasFollowing = followBottom.current;
          followBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72;
          if (followBottom.current) setUnseen(false);
          if (!wasFollowing && followBottom.current && lastPersisted?.id) markRead.mutate(lastPersisted.id);
        }}
        role="log"
        aria-label="메시지 타임라인"
        aria-live="polite"
        aria-relevant="additions text"
        tabIndex={0}
      >
        {older?.hasMore && (
          <button className="history-more" type="button" disabled={loadingOlder} onClick={() => void previous()}>
            {loadingOlder ? '이전 대화 읽는 중…' : '이전 대화 더 보기'}
          </button>
        )}
        {historyError && <p role="alert" className="form-error">{historyError}</p>}
        {messages.length === 0 && (
          <div className="conversation-empty">
            <h2>첫 메시지를 보내 보세요.</h2>
          </div>
        )}
        {buildEntries(messages).map((entry) => {
          if (entry.kind === 'divider') {
            return (
              <p className="day-divider" key={entry.key}>
                <span>{entry.label}</span>
              </p>
            );
          }

          const { message, head, tail } = entry;
          const mine = message.senderId === currentUser.id;
          return (
            <article
              className={[
                'message-row',
                mine ? 'message-mine' : '',
                head ? 'is-head' : 'is-run',
                tail ? 'is-tail' : '',
              ].filter(Boolean).join(' ')}
              key={entry.key}
              data-status={message.status}
              data-message-key={message.id ?? message.clientMessageId}
            >
              {head ? (
                <span className={`message-avatar ${avatarTone(message.senderId, mine)}`} aria-hidden="true">
                  {message.senderNickname.slice(0, 1)}
                </span>
              ) : (
                <span className="message-avatar message-avatar-blank" aria-hidden="true" />
              )}
              <div className="message-block">
                {head && (
                  <div className="message-head">
                    <span className="message-sender">
                      {message.senderNickname}
                      {message.senderBot && <span className="bot-badge">BOT</span>}
                    </span>
                    <time className="message-time" dateTime={message.createdAt}>
                      {formatMessageTime(message.createdAt)}
                    </time>
                    {mine && <DeliveryBadge status={message.status} />}
                  </div>
                )}
                <div className="message-line">
                  <div className="message-bubble">
                    <p>{message.content}</p>
                  </div>
                  {!head && mine && (
                    <span className="message-meta">
                      <DeliveryBadge status={message.status} />
                    </span>
                  )}
                </div>
                {mine && ['FAILED', 'UNKNOWN'].includes(message.status) && (
                  <button className="message-retry" type="button" onClick={() => retry(message)}>다시 보내기</button>
                )}
                {mine && message.status === 'UNKNOWN' && (
                  <button type="button" className="message-retry" onClick={() => void checkMessage(room.id, message.clientMessageId)}>저장 여부 확인</button>
                )}
                {message.failureReason && <p className="message-error" role="alert">{message.failureReason}</p>}
              </div>
            </article>
          );
        })}
      </div>

      {unseen && (
        <button
          type="button"
          className="latest-messages"
          onClick={() => {
            followBottom.current = true;
            timelineRef.current?.scrollTo({ top: timelineRef.current.scrollHeight });
            setUnseen(false);
            if (lastPersisted?.id) markRead.mutate(lastPersisted.id);
          }}
        >
          최근 대화로 이동
        </button>
      )}

      <form className="composer" onSubmit={submit}>
        <label className="sr-only" htmlFor="message-content">메시지</label>
        <div className="composer-box">
          <textarea
            id="message-content"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={
              connectionStatus === 'ONLINE'
                ? room.type === 'GROUP'
                  ? `# ${room.displayName}에 메시지 보내기`
                  : `${room.displayName}님에게 메시지 보내기`
                : '연결이 복구될 때까지 기다려 주세요'
            }
            maxLength={2000}
            rows={1}
            disabled={connectionStatus !== 'ONLINE'}
          />
          <div className="composer-actions">
            {content.length > 1800 && (
              <span role="status">{content.length.toLocaleString('ko-KR')}/2,000</span>
            )}
            <button type="submit" disabled={connectionStatus !== 'ONLINE' || !content.trim()}>
              보내기
            </button>
          </div>
        </div>
      </form>
    </main>
  );
}
