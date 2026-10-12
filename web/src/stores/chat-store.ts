import { create } from 'zustand';
import type {
  ChatMessage,
  ConnectionStatus,
  PersistedAck,
  PublishAck,
  PublishError,
} from '../types';

interface ChatState {
  selectedRoomId: number | null;
  connectionStatus: ConnectionStatus;
  messagesByRoom: Record<number, ChatMessage[]>;
  historyCursorByRoom: Record<number, number>;
  olderByRoom: Record<number, { hasMore: boolean; cursor: number | null }>;
  setOlderPage: (roomId: number, hasMore: boolean, cursor: number | null) => void;
  forgetRoom: (roomId: number) => void;
  markUnknown: (roomId: number, clientMessageId: string, reason?: string) => void;
  completeHistorySync: (roomId: number, cursor: number) => void;
  onlineByRoom: Record<number, number[]>;
  connectionNotice: string | null;
  selectRoom: (roomId: number | null) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setConnectionNotice: (notice: string | null) => void;
  setOnlineMembers: (roomId: number, userIds: number[]) => void;
  applyPresence: (roomId: number, userId: number, online: boolean) => void;
  replaceMessages: (roomId: number, messages: ChatMessage[]) => void;
  mergePersistedMessages: (roomId: number, messages: ChatMessage[]) => void;
  addOptimisticMessage: (message: ChatMessage) => void;
  applyAccepted: (ack: PublishAck) => void;
  applyPersistedAck: (ack: PersistedAck) => void;
  applyPersistedMessage: (message: ChatMessage) => void;
  applyFailed: (error: PublishError) => void;
  clear: () => void;
}

function mergeMessage(list: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const existingIndex = list.findIndex(
    (message) =>
      (incoming.id !== null && message.id === incoming.id) ||
      (message.clientMessageId === incoming.clientMessageId && message.senderId === incoming.senderId),
  );
  const next = [...list];
  if (existingIndex >= 0) {
    if (next[existingIndex].status === 'PERSISTED' && incoming.status !== 'PERSISTED') return next;
    next[existingIndex] = { ...next[existingIndex], ...incoming, failureReason: undefined };
  } else {
    next.push(incoming);
  }
  return next.sort((left, right) => {
    if (left.id !== null && right.id !== null) return left.id - right.id;
    return new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime();
  });
}

function updateByClientId(
  state: ChatState,
  roomId: number,
  clientMessageId: string,
  update: (message: ChatMessage) => ChatMessage,
): Partial<ChatState> {
  const messages = state.messagesByRoom[roomId] ?? [];
  return {
    messagesByRoom: {
      ...state.messagesByRoom,
      [roomId]: messages.map((message) =>
        message.clientMessageId === clientMessageId ? update(message) : message,
      ),
    },
  };
}

export const useChatStore = create<ChatState>((set) => ({
  selectedRoomId: null,
  connectionStatus: 'OFFLINE',
  messagesByRoom: {},
  historyCursorByRoom: {},
  olderByRoom: {},
  onlineByRoom: {},
  connectionNotice: null,
  completeHistorySync: (roomId, cursor) => set((state) => ({
    historyCursorByRoom: {
      ...state.historyCursorByRoom,
      [roomId]: Math.max(state.historyCursorByRoom[roomId] ?? 0, cursor),
    },
  })),
  setOlderPage: (roomId, hasMore, cursor) => set(state => ({ olderByRoom: { ...state.olderByRoom, [roomId]: { hasMore, cursor } } })),
  forgetRoom: (roomId) => set(state => {
    const messages = { ...state.messagesByRoom }; delete messages[roomId];
    const cursors = { ...state.historyCursorByRoom }; delete cursors[roomId];
    const older = { ...state.olderByRoom }; delete older[roomId];
    return { messagesByRoom: messages, historyCursorByRoom: cursors, olderByRoom: older, selectedRoomId: state.selectedRoomId === roomId ? null : state.selectedRoomId };
  }),
  markUnknown: (roomId, key, reason) => set(state => updateByClientId(state, roomId, key, message => message.status === 'PERSISTED' ? message : ({ ...message, status: 'UNKNOWN', failureReason: reason }))),
  selectRoom: (selectedRoomId) => set({ selectedRoomId }),
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
  setConnectionNotice: (connectionNotice) => set({ connectionNotice }),
  setOnlineMembers: (roomId, userIds) =>
    set((state) => ({ onlineByRoom: { ...state.onlineByRoom, [roomId]: userIds } })),
  applyPresence: (roomId, userId, online) =>
    set((state) => {
      const current = new Set(state.onlineByRoom[roomId] ?? []);
      if (online) current.add(userId);
      else current.delete(userId);
      return { onlineByRoom: { ...state.onlineByRoom, [roomId]: [...current] } };
    }),
  replaceMessages: (roomId, messages) =>
    set((state) => ({ messagesByRoom: { ...state.messagesByRoom, [roomId]: messages } })),
  mergePersistedMessages: (roomId, messages) =>
    set((state) => ({
      messagesByRoom: {
        ...state.messagesByRoom,
        [roomId]: messages.reduce(
          (current, message) => mergeMessage(current, message),
          state.messagesByRoom[roomId] ?? [],
        ),
      },
    })),
  addOptimisticMessage: (message) =>
    set((state) => ({
      messagesByRoom: {
        ...state.messagesByRoom,
        [message.roomId]: mergeMessage(state.messagesByRoom[message.roomId] ?? [], message),
      },
    })),
  applyAccepted: (ack) =>
    set((state) =>
      updateByClientId(state, ack.roomId, ack.clientMessageId, (message) => ({
        ...message,
        status: message.status === 'PERSISTED' ? 'PERSISTED' : 'ACCEPTED',
      })),
    ),
  applyPersistedAck: (ack) =>
    set((state) =>
      updateByClientId(state, ack.roomId, ack.clientMessageId, (message) => message.status === 'PERSISTED' ? message : ({
        ...message,
        id: ack.messageId,
        messageKey: ack.messageKey,
        status: 'PERSISTED',
        createdAt: ack.persistedAt,
        failureReason: undefined,
      })),
    ),
  applyPersistedMessage: (message) =>
    set((state) => ({
      messagesByRoom: {
        ...state.messagesByRoom,
        [message.roomId]: mergeMessage(state.messagesByRoom[message.roomId] ?? [], message),
      },
    })),
  applyFailed: (error) =>
    set((state) =>
      updateByClientId(state, error.roomId, error.clientMessageId, (message) => message.status === 'PERSISTED' ? message : ({
        ...message,
        status: error.status,
        failureReason: error.reason,
      })),
    ),
  clear: () =>
    set({
      selectedRoomId: null,
      connectionStatus: 'OFFLINE',
      messagesByRoom: {},
      historyCursorByRoom: {},
      olderByRoom: {},
      onlineByRoom: {},
      connectionNotice: null,
    }),
}));

export function lastPersistedMessageId(messages: ChatMessage[]): number | undefined {
  return messages.reduce<number | undefined>(
    (highest, message) =>
      message.status === 'PERSISTED' && message.id !== null
        ? Math.max(highest ?? 0, message.id)
        : highest,
    undefined,
  );
}
