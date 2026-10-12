import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { clearInvite } from '../lib/invite';

export function InvitePreview({ token, invite, onDone }: { token: string; invite: string; onDone: (roomId?: number) => void }) {
  const queryClient = useQueryClient();
  const preview = useQuery({ queryKey: ['invite', invite], queryFn: () => api.previewInvite(token, invite), retry: false });
  const join = useMutation({
    mutationFn: () => api.acceptInvite(token, invite),
    onSuccess: async room => {
      await queryClient.invalidateQueries({ queryKey: ['rooms'] });
      clearInvite();
      onDone(room.id);
    },
  });
  return <main className="invite-preview" id="main-content">
    <p className="eyebrow">그룹 초대</p>
    {preview.isPending && <p role="status">초대를 확인하는 중…</p>}
    {preview.error && <p className="form-error" role="alert">{preview.error.message}</p>}
    {preview.data && <>
      <h1>{preview.data.name}</h1>
      <p>{preview.data.memberCount}명이 함께 대화하고 있습니다.</p>
      <p>참여 전 대화까지 전체 기록을 볼 수 있습니다.</p>
      <p>퇴장하거나 내보내지면 대화 기록을 다시 볼 수 없습니다.</p>
      <p className="muted">초대 만료: {new Date(preview.data.expiresAt).toLocaleString('ko-KR')}</p>
      <button type="button" disabled={join.isPending} onClick={() => join.mutate()}>{preview.data.alreadyMember ? '참여 중인 그룹 열기' : '초대 수락하고 참여'}</button>
    </>}
    {join.error && <p className="form-error" role="alert">{join.error.message}</p>}
    <button type="button" className="link-action" onClick={() => { clearInvite(); onDone(); }}>초대 닫기</button>
  </main>;
}
