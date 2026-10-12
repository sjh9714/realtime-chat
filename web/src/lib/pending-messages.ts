import { z } from 'zod';
import type { ChatMessage } from '../types';

const pendingSchema = z.array(z.object({
  id: z.number().nullable(), messageKey: z.string().nullable(), clientMessageId: z.string().min(1),
  roomId: z.number().int().positive(), senderId: z.number().int().positive(), senderNickname: z.string(),
  content: z.string().max(2000), type: z.literal('TEXT'), createdAt: z.string(),
  status: z.enum(['SENDING', 'ACCEPTED', 'UNKNOWN', 'FAILED']), failureReason: z.string().optional(),
}));

export function restorePending(userId: number): ChatMessage[] {
  try {
    const parsed = pendingSchema.safeParse(JSON.parse(sessionStorage.getItem(`relay.pending.${userId}`) ?? '[]'));
    if (!parsed.success) return [];
    return parsed.data.filter(message => message.senderId === userId).map(message => ({
      ...message, status: message.status === 'FAILED' ? 'FAILED' : 'UNKNOWN',
    }));
  } catch { return []; }
}

export function savePending(userId: number, messages: ChatMessage[]): boolean {
  try {
    const pending = messages.filter(message => message.senderId === userId && message.status !== 'PERSISTED');
    if (pending.length) sessionStorage.setItem(`relay.pending.${userId}`, JSON.stringify(pending));
    else sessionStorage.removeItem(`relay.pending.${userId}`);
    return true;
  } catch { return false; }
}
