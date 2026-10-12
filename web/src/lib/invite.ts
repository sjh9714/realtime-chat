// Keep the opaque invitation in the URL until the user accepts or dismisses it.
const PARAM = 'invite';
export function pendingInvite(): string | null {
  return new URLSearchParams(window.location.search).get(PARAM);
}
export function hasPendingInvite(): boolean { return pendingInvite() !== null; }
export function clearInvite() {
  const url = new URL(window.location.href);
  url.searchParams.delete(PARAM);
  window.history.replaceState(null, '', url.toString());
}
export function inviteUrl(token: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set(PARAM, token);
  return url.toString();
}
