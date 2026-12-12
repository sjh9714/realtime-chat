import type { DeliveryStatus } from '../types';

interface DeliveryBadgeProps {
  status: DeliveryStatus;
}

const labels: Record<DeliveryStatus, string> = {
  SENDING: '보내는 중',
  ACCEPTED: '서버 접수',
  PERSISTED: '서버 저장 완료',
  FAILED: '실패',
  UNKNOWN: '저장 여부 확인 중',
};

export function DeliveryBadge({ status }: DeliveryBadgeProps) {
  return (
    <span className={`delivery-badge delivery-${status.toLowerCase()}`}>
      {status === 'PERSISTED' ? <span className="delivery-check" aria-hidden="true">✓</span> : <i aria-hidden="true" />}
      <span>{labels[status]}</span>
    </span>
  );
}
