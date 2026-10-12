import { Client, type IMessage, type StompSubscription } from '@stomp/stompjs';
import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ZodType } from 'zod';
import { api, ApiError, WS_URL } from '../api';
import {
  chatMessageSchema,
  persistedAckSchema,
  presenceEventSchema,
  publishAckSchema,
  publishErrorSchema,
  stompErrorSchema,
} from '../schemas';
import { lastPersistedMessageId, useChatStore } from '../stores/chat-store';
import type { ChatMessage, Room, UserSummary } from '../types';
import { restorePending, savePending } from '../lib/pending-messages';

interface UseChatSocketOptions {
  token: string;
  currentUser: UserSummary;
  selectedRoomId: number | null;
}

interface SendMessageOptions {
  content: string;
  clientMessageId?: string;
}

function parseFrame<T>(frame: IMessage, schema: ZodType<T>): T | null {
  try {
    const result = schema.safeParse(JSON.parse(frame.body) as unknown);
    if (result.success) return result.data;
  } catch {
    // Invalid frames are reported below without crashing the STOMP callback.
  }
  useChatStore
    .getState()
    .setConnectionNotice('서버 응답 형식이 올바르지 않아 해당 이벤트를 무시했습니다.');
  return null;
}

export function useChatSocket({
  token,
  currentUser,
  selectedRoomId,
}: UseChatSocketOptions) {
  const queryClient = useQueryClient();
  const clientRef = useRef<Client | null>(null);
  const roomSubscriptionsRef = useRef<StompSubscription[]>([]);
  const selectedRoomRef = useRef(selectedRoomId);
  const heartbeatRef = useRef<number | null>(null);
  const syncing = useRef(new Set<number>());
  const pendingChecks = useRef(new Set<string>());

  useEffect(() => {
    const store = useChatStore.getState();
    restorePending(currentUser.id).forEach(store.addOptimisticMessage);
    return useChatStore.subscribe(state => {
      if (!savePending(currentUser.id, Object.values(state.messagesByRoom).flat()) && state.connectionNotice !== '임시 전송을 브라우저에 보관하지 못했습니다. 새로고침 전에 저장 상태를 확인해주세요.') {
        state.setConnectionNotice('임시 전송을 브라우저에 보관하지 못했습니다. 새로고침 전에 저장 상태를 확인해주세요.');
      }
    });
  }, [currentUser.id]);

  const loseAccess = useCallback((roomId: number) => {
    useChatStore.getState().forgetRoom(roomId);
    queryClient.setQueriesData<Room[]>({ queryKey: ['rooms'] }, rooms => rooms?.filter(room => room.id !== roomId));
    queryClient.removeQueries({ queryKey: ['room', roomId] });
    void queryClient.invalidateQueries({ queryKey: ['rooms'] });
    useChatStore.getState().setConnectionNotice('이 대화방의 참여가 종료되었습니다. 방장의 새 초대로 다시 참여할 수 있습니다.');
  }, [queryClient]);

  const checkMessage = useCallback(async (roomId: number, key: string) => {
    if (pendingChecks.current.has(key)) return;
    pendingChecks.current.add(key);
    const store = useChatStore.getState();
    try { store.applyPersistedMessage(await api.messageStatus(token, roomId, key)); }
    catch (error) {
      if (error instanceof ApiError && error.status === 403) loseAccess(roomId);
      else store.markUnknown(roomId, key, error instanceof ApiError && error.status === 404
        ? '아직 저장된 메시지를 찾지 못했습니다. 같은 요청으로 다시 보낼 수 있습니다.'
        : '저장 여부를 확인하지 못했습니다. 연결 후 다시 확인해주세요.');
    } finally { pendingChecks.current.delete(key); }
  }, [token, loseAccess]);

  const syncRoom = useCallback(
    async (roomId: number) => {
      if (syncing.current.has(roomId)) return;
      syncing.current.add(roomId);
      const store = useChatStore.getState();
      const afterMessageId = store.historyCursorByRoom[roomId];
      try {
        if (afterMessageId === undefined) {
          const page = await api.messages(token, roomId);
          store.mergePersistedMessages(roomId, page.messages);
          store.completeHistorySync(roomId, lastPersistedMessageId(page.messages) ?? 0);
          store.setOlderPage(roomId, page.hasMore, page.nextCursor);
        } else {
          let cursor = afterMessageId;
          let hasMore = true;
          while (hasMore) {
            const response = await api.syncMessages(token, roomId, cursor);
            store.mergePersistedMessages(roomId, response.messages);
            const nextCursor = response.lastMessageId ?? cursor;
            if (response.hasMore && nextCursor <= cursor) {
              throw new Error('메시지 동기화 기준이 진행되지 않았습니다. 다시 연결해 주세요.');
            }
            cursor = nextCursor;
            hasMore = response.hasMore && response.messages.length > 0;
          }
          store.completeHistorySync(roomId, cursor);
        }
        const online = await api.onlineMembers(token, roomId);
        store.setOnlineMembers(roomId, online);
        store.setConnectionNotice(null);
        const pending = (useChatStore.getState().messagesByRoom[roomId] ?? []).filter(message => message.senderId === currentUser.id && message.status === 'UNKNOWN');
        await Promise.all(pending.map(message => checkMessage(roomId, message.clientMessageId)));
      } catch (error) {
        if (error instanceof ApiError && error.status === 403) { loseAccess(roomId); return; }
        store.setConnectionNotice(
          error instanceof Error ? error.message : '누락 메시지를 동기화하지 못했습니다.',
        );
      } finally { syncing.current.delete(roomId); }
    },
    [token, currentUser.id, checkMessage, loseAccess],
  );

  useEffect(() => {
    const syncActive = () => {
      if (!document.hidden && selectedRoomRef.current !== null) void syncRoom(selectedRoomRef.current);
    };
    const interval = window.setInterval(syncActive, 10000);
    window.addEventListener('focus', syncActive);
    document.addEventListener('visibilitychange', syncActive);
    return () => { window.clearInterval(interval); window.removeEventListener('focus', syncActive); document.removeEventListener('visibilitychange', syncActive); };
  }, [syncRoom]);

  const unsubscribeRoom = useCallback(() => {
    roomSubscriptionsRef.current.forEach((subscription) => subscription.unsubscribe());
    roomSubscriptionsRef.current = [];
  }, []);

  const subscribeRoom = useCallback(
    async (roomId: number) => {
      const client = clientRef.current;
      if (!client?.connected) return;
      try { await api.room(token, roomId); }
      catch (error) { if (error instanceof ApiError && error.status === 403) loseAccess(roomId); return; }
      if (!client.connected || selectedRoomRef.current !== roomId) return;
      unsubscribeRoom();
      roomSubscriptionsRef.current = [
        client.subscribe(`/topic/room.${roomId}`, (frame) => {
          const message = parseFrame(frame, chatMessageSchema);
          if (!message) return;
          useChatStore.getState().applyPersistedMessage(message);
          void queryClient.invalidateQueries({ queryKey: ['rooms'] });
        }),
        client.subscribe(`/topic/room.${roomId}.presence`, (frame) => {
          const event = parseFrame(frame, presenceEventSchema);
          if (!event) return;
          useChatStore
            .getState()
            .applyPresence(roomId, event.userId, event.status === 'ONLINE');
        }),
      ];
      void syncRoom(roomId);
    },
    [queryClient, syncRoom, unsubscribeRoom, token, loseAccess],
  );

  useEffect(() => {
    selectedRoomRef.current = selectedRoomId;
    if (selectedRoomId !== null && clientRef.current?.connected) {
      subscribeRoom(selectedRoomId);
    } else if (selectedRoomId === null) {
      unsubscribeRoom();
    }
  }, [selectedRoomId, subscribeRoom, unsubscribeRoom]);

  useEffect(() => {
    const store = useChatStore.getState();
    store.setConnectionStatus('CONNECTING');

    const client = new Client({
      brokerURL: WS_URL,
      connectHeaders: { Authorization: `Bearer ${token}` },
      reconnectDelay: 1_500,
      heartbeatIncoming: 20_000,
      heartbeatOutgoing: 20_000,
      connectionTimeout: 8_000,
      onConnect: () => {
        const current = useChatStore.getState();
        current.setConnectionStatus('ONLINE');
        void queryClient.invalidateQueries({ queryKey: ['rooms'] });
        void queryClient.invalidateQueries({ queryKey: ['room'] });
        current.setConnectionNotice('연결이 복구되었습니다. 누락 메시지를 확인하고 있습니다.');

        client.subscribe('/user/queue/messages/ack', (frame) => {
          const ack = parseFrame(frame, publishAckSchema);
          if (ack) current.applyAccepted(ack);
        });
        client.subscribe('/user/queue/messages/persisted', (frame) => {
          const ack = parseFrame(frame, persistedAckSchema);
          if (!ack) return;
          current.applyPersistedAck(ack);
          void queryClient.invalidateQueries({ queryKey: ['rooms'] });
        });
        client.subscribe('/user/queue/messages/error', (frame) => {
          const error = parseFrame(frame, publishErrorSchema);
          if (error) current.applyFailed(error);
        });
        client.subscribe('/user/queue/errors', (frame) => {
          const error = parseFrame(frame, stompErrorSchema);
          if (!error) return;
          if (error.clientMessageId && error.roomId) {
            current.applyFailed({
              clientMessageId: error.clientMessageId,
              roomId: error.roomId,
              status: 'FAILED',
              code: error.code,
              reason: error.message,
              failedAt: error.timestamp,
            });
          }
          current.setConnectionNotice(error.message);
        });

        const roomId = selectedRoomRef.current;
        if (roomId !== null) subscribeRoom(roomId);
        heartbeatRef.current = window.setInterval(() => {
          if (client.connected) {
            client.publish({ destination: '/app/presence.heartbeat', body: '{}' });
          }
        }, 25_000);
      },
      onWebSocketClose: () => {
        roomSubscriptionsRef.current = [];
        useChatStore.getState().setConnectionStatus('OFFLINE');
        const state = useChatStore.getState();
        Object.values(state.messagesByRoom).flat().filter(message => ['SENDING', 'ACCEPTED'].includes(message.status)).forEach(message => state.markUnknown(message.roomId, message.clientMessageId));
        void queryClient.invalidateQueries({ queryKey: ['rooms'] });
        useChatStore
          .getState()
          .setConnectionNotice('연결이 끊겼습니다. 전송을 멈추고 자동 재연결 중입니다.');
        if (heartbeatRef.current !== null) window.clearInterval(heartbeatRef.current);
      },
      onStompError: (frame) => {
        useChatStore
          .getState()
          .setConnectionNotice(frame.headers.message ?? '실시간 연결에서 오류가 발생했습니다.');
      },
    });
    clientRef.current = client;
    client.activate();

    return () => {
      unsubscribeRoom();
      if (heartbeatRef.current !== null) window.clearInterval(heartbeatRef.current);
      clientRef.current = null;
      void client.deactivate();
      store.setConnectionStatus('OFFLINE');
    };
  }, [queryClient, subscribeRoom, token, unsubscribeRoom]);

  const sendMessage = useCallback(
    ({ content, clientMessageId = crypto.randomUUID() }: SendMessageOptions) => {
      if (selectedRoomId === null) return;
      const optimistic: ChatMessage = {
        id: null,
        messageKey: null,
        clientMessageId,
        roomId: selectedRoomId,
        senderId: currentUser.id,
        senderNickname: currentUser.nickname,
        content,
        type: 'TEXT',
        status: 'SENDING',
        createdAt: new Date().toISOString(),
      };
      const store = useChatStore.getState();
      store.addOptimisticMessage(optimistic);

      const client = clientRef.current;
      if (!client?.connected) {
        store.applyFailed({
          clientMessageId,
          roomId: selectedRoomId,
          status: 'FAILED',
          code: 'SOCKET_OFFLINE',
          reason: '연결이 복구된 뒤 다시 보내 주세요.',
          failedAt: new Date().toISOString(),
        });
        return;
      }
      client.publish({
        destination: '/app/chat.send',
        body: JSON.stringify({
          clientMessageId,
          roomId: selectedRoomId,
          content,
          type: 'TEXT',
        }),
      });
    },
    [currentUser.id, currentUser.nickname, selectedRoomId],
  );

  // A missing ACK is uncertain, not a proven save failure. Reuse the same ID on retry.
  useEffect(() => {
    const check = window.setInterval(() => {
      const store = useChatStore.getState();
      Object.values(store.messagesByRoom).flat().filter(message => message.senderId === currentUser.id && ['SENDING', 'ACCEPTED'].includes(message.status) && Date.now() - Date.parse(message.createdAt) > 8000)
        .forEach(message => { store.markUnknown(message.roomId, message.clientMessageId); void checkMessage(message.roomId, message.clientMessageId); });
    }, 2000);
    return () => window.clearInterval(check);
  }, [currentUser.id, checkMessage]);

  const loadOlder = useCallback(async (roomId: number) => {
    const previous = useChatStore.getState().olderByRoom[roomId];
    if (!previous?.hasMore || previous.cursor === null) return;
    const page = await api.messages(token, roomId, previous.cursor);
    useChatStore.getState().mergePersistedMessages(roomId, page.messages);
    useChatStore.getState().setOlderPage(roomId, page.hasMore, page.nextCursor);
  }, [token]);

  return { sendMessage, syncRoom, checkMessage, loadOlder };
}
