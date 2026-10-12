import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { inviteUrl } from '../lib/invite';
import { useChatStore } from '../stores/chat-store';

export function GroupManagement({ token, roomId, userId, onClose }: { token: string; roomId: number; userId: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [link, setLink] = useState('');
  const [notice, setNotice] = useState('');
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ['room', roomId], queryFn: () => api.room(token, roomId), refetchInterval: 3000 });
  const action = useMutation({
    mutationFn: async (perform: () => Promise<unknown>) => perform(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['room', roomId] });
      await queryClient.invalidateQueries({ queryKey: ['rooms'] });
    },
  });
  useEffect(() => {
    const element = dialog.current!;
    const returnFocus = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); returnFocus?.focus(); };
  }, []);
  const owner = detail.data?.ownerId === userId;
  const members = detail.data?.members ?? [];
  const mustTransfer = owner && members.length > 1;
  return <dialog ref={dialog} className="group-management" aria-labelledby="management-title" onCancel={onClose}>
    <header><h2 id="management-title">구성원 관리</h2><button type="button" onClick={onClose}>관리 닫기</button></header>
    {detail.error && <p role="alert">{detail.error.message}</p>}
    <p>현재 방장: {members.find(member => member.userId === detail.data?.ownerId)?.nickname ?? '확인 중'}</p>
    <p className="muted">모든 구성원은 참여 전 대화까지 읽을 수 있습니다.</p>
    {owner && <section aria-label="그룹 초대 관리">
      <h3>초대 링크</h3>
      <p>7일 동안 유효합니다. 새 링크를 발급하면 이전 링크는 사용할 수 없습니다.</p>
      <div className="group-actions">
        <button type="button" disabled={action.isPending} onClick={() => action.mutate(async () => {
          const invite = await api.issueInvite(token, roomId);
          setLink(inviteUrl(invite.token));
          setNotice(`만료: ${new Date(invite.expiresAt).toLocaleString('ko-KR')}`);
        })}>새 초대 링크 발급</button>
        <button type="button" disabled={action.isPending} onClick={() => action.mutate(async () => {
          await api.revokeInvite(token, roomId); setLink(''); setNotice('기존 초대 링크를 폐기했습니다.');
        })}>초대 링크 폐기</button>
      </div>
      {link && <div className="invite-field"><label htmlFor="issued-invite">초대 링크</label><input id="issued-invite" value={link} readOnly onFocus={event => event.target.select()} />
        <button type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(link); setNotice('초대 링크를 복사했습니다.'); }
          catch { setNotice('복사하지 못했습니다. 위 주소를 선택해서 복사해주세요.'); }
        }}>링크 복사</button></div>}
      {notice && <p role="status">{notice}</p>}
    </section>}
    <ul className="group-members">{members.map(member => <li key={member.userId}>
      <span>{member.nickname}{member.userId === userId ? ' (나)' : ''}{member.userId === detail.data?.ownerId ? ' · 방장' : ''}</span>
      {owner && member.userId !== userId && <div className="group-actions">
        <button type="button" disabled={action.isPending} aria-label={`${member.nickname}에게 방장 넘기기`} onClick={() => action.mutate(() => api.transfer(token, roomId, member.userId))}>방장 넘기기</button>
        <button type="button" className="danger-text" disabled={action.isPending} aria-label={`${member.nickname} 내보내기`} onClick={() => action.mutate(() => api.kick(token, roomId, member.userId))}>내보내기</button>
      </div>}
    </li>)}</ul>
    {mustTransfer ? <p>나가기 전에 다른 구성원에게 방장을 넘겨주세요.</p> : <p>{members.length === 1 ? '마지막 구성원이 나가면 그룹이 종료됩니다.' : '나가면 이 그룹의 대화 기록과 새 메시지에 접근할 수 없습니다.'}</p>}
    <button type="button" className="danger-text" disabled={mustTransfer || action.isPending || !detail.data} onClick={() => action.mutate(async () => {
      await api.leave(token, roomId);
      queryClient.setQueriesData<Awaited<ReturnType<typeof api.rooms>>>({ queryKey: ['rooms'] }, rooms => rooms?.filter(room => room.id !== roomId));
      useChatStore.getState().forgetRoom(roomId);
      queryClient.removeQueries({ queryKey: ['room', roomId] });
      onClose();
    })}>그룹에서 나가기</button>
    {action.error && <p className="form-error" role="alert">{action.error.message}</p>}
  </dialog>;
}
