import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }); });
const base = process.env.E2E_API_URL ?? 'http://localhost:18083';
type Account = { token: string; userId: number; nickname: string; email: string };
async function account(request: APIRequestContext): Promise<Account> {
  const response = await request.post(`${base}/api/auth/signup`, { data: { email: `${crypto.randomUUID()}@example.com`, password: 'Password123!', nickname: '복구 팀원' } });
  expect(response.status()).toBe(201);
  return response.json();
}
async function call(request: APIRequestContext, user: Account, path: string, data?: unknown, method = data === undefined ? 'GET' : 'POST') {
  const response = await request.fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${user.token}` }, data });
  expect(response.ok()).toBe(true);
  return response.status() === 204 ? null : response.json();
}
async function open(page: Page, user: Account) {
  await page.addInitScript(user => sessionStorage.setItem('relay-auth', JSON.stringify({ state: { session: user }, version: 0 })), user);
  await page.goto('/');
  await expect(page.getByLabel('메시지', { exact: true })).toBeEnabled();
}
async function send(request: APIRequestContext, user: Account, roomId: number, content: string) {
  return call(request, user, `/api/rooms/${roomId}/messages`, { roomId, clientMessageId: crypto.randomUUID(), content, type: 'TEXT' });
}

test('이전 기록을 읽는 위치를 유지하고 중간 누락과 여러 페이지의 동기화를 복구한다', async ({ page, request }) => {
  const user = await account(request);
  const room = await call(request, user, '/api/rooms/group', { name: '기록 복구 스터디' });
  for (let n = 1; n <= 120; n++) await send(request, user, room.id, `이전 논의 ${n}`);
  let drop = false;
  await page.routeWebSocket('**/ws', socket => {
    const server = socket.connectToServer();
    server.onMessage(frame => { if (!drop || !frame.toString().includes('MESSAGE')) socket.send(frame); });
  });
  await open(page, user);
  const timeline = page.getByRole('log');
  await expect(timeline.locator('.message-row')).toHaveCount(50);
  await page.getByRole('button', { name: '이전 대화 더 보기' }).click();
  await expect(timeline.locator('.message-row')).toHaveCount(100);
  await timeline.evaluate(el => { el.scrollTop = 250; });
  const anchor = timeline.locator('.message-row').filter({ hasText: '이전 논의 24' });
  await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
  const before = await anchor.evaluate(el => el.getBoundingClientRect().top);
  await send(request, user, room.id, '읽는 도중 새 소식');
  await expect(timeline.getByText('읽는 도중 새 소식')).toBeAttached();
  expect(Math.abs((await anchor.evaluate(el => el.getBoundingClientRect().top)) - before)).toBeLessThan(3);
  await page.getByRole('button', { name: '이전 대화 더 보기' }).click();
  await expect(timeline.locator('.message-row')).toHaveCount(121);
  await expect(timeline.getByText('이전 논의 1', { exact: true })).toBeAttached();
  drop = true;
  for (let n = 1; n <= 115; n++) await send(request, user, room.id, `누락 논의 ${n}`);
  // A later live ID must never advance the completed history cursor past missing messages.
  drop = false;
  await send(request, user, room.id, '누락 다음의 실시간 메시지');
  await expect(timeline.getByText('누락 다음의 실시간 메시지')).toBeAttached();
  let failed = false;
  await page.route('**/messages/sync?*', async route => {
    if (!failed && !route.request().url().includes('afterMessageId=0')) { failed = true; await route.abort(); }
    else await route.continue();
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('status')).toContainText('fetch');
  await page.unroute('**/messages/sync?*');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(timeline.getByText('누락 논의 1', { exact: true })).toBeAttached();
  await expect(timeline.getByText('누락 논의 115', { exact: true })).toBeAttached();
  await expect(timeline.locator('.message-row')).toHaveCount(237);
});

test('저장 확인 응답을 잃고 새로고침해도 같은 요청이 한 번만 저장된다', async ({ page, request }) => {
  const user = await account(request);
  const room = await call(request, user, '/api/rooms/group', { name: '저장 확인 스터디' });
  let drop = true;
  await page.routeWebSocket('**/ws', socket => {
    const server = socket.connectToServer();
    server.onMessage(frame => { if (!drop || !frame.toString().includes('MESSAGE')) socket.send(frame); });
  });
  await open(page, user);
  await page.getByLabel('메시지', { exact: true }).fill('응답을 놓친 메시지');
  await page.getByRole('button', { name: '보내기', exact: true }).click();
  const row = page.getByRole('log').locator('.message-row').filter({ hasText: '응답을 놓친 메시지' });
  await expect(row).toHaveAttribute('data-status', 'SENDING');
  const pending = await page.evaluate(id => JSON.parse(sessionStorage.getItem(`relay.pending.${id}`) ?? '[]')[0], user.userId);
  expect(pending.clientMessageId).toBeTruthy();
  await expect.poll(async () => (await call(request, user, `/api/rooms/${room.id}/messages`)).messages.length).toBe(1);
  drop = false;
  await page.reload();
  await expect(row).toHaveAttribute('data-status', 'PERSISTED');
  const retry = await call(request, user, `/api/rooms/${room.id}/messages`, { roomId: room.id, clientMessageId: pending.clientMessageId, content: pending.content, type: 'TEXT' });
  expect(retry.clientMessageId).toBe(pending.clientMessageId);
  expect((await call(request, user, `/api/rooms/${room.id}/messages`)).messages).toHaveLength(1);
});

test('폐기한 초대는 로그인 후에도 참여할 수 없다', async ({ page, request }) => {
  const owner = await account(request); const visitor = await account(request);
  const room = await call(request, owner, '/api/rooms/group', { name: '폐기된 초대' });
  const invite = await call(request, owner, `/api/rooms/${room.id}/invitations`, {}, 'POST');
  await call(request, owner, `/api/rooms/${room.id}/invitations`, undefined, 'DELETE');
  await page.addInitScript(user => sessionStorage.setItem('relay-auth', JSON.stringify({ state: { session: user }, version: 0 })), visitor);
  await page.goto(`/?invite=${invite.token}`);
  await expect(page.getByRole('alert')).toContainText('만료');
  await expect(page.getByRole('button', { name: '초대 수락하고 참여' })).toHaveCount(0);
});

test('저장되지 않은 전송을 확인한 뒤 같은 식별값으로 다시 보낸다', async ({ page, request }) => {
  const user = await account(request);
  const room = await call(request, user, '/api/rooms/group', { name: '재전송 스터디' });
  let interrupted = false;
  await page.routeWebSocket('**/ws', socket => {
    const server = socket.connectToServer();
    socket.onMessage(frame => {
      if (!interrupted && frame.toString().includes('다시 보낼 논의')) {
        interrupted = true;
        socket.close(); server.close();
      } else server.send(frame);
    });
  });
  await open(page, user);
  await page.getByLabel('메시지', { exact: true }).fill('다시 보낼 논의');
  await page.getByRole('button', { name: '보내기', exact: true }).click();
  const row = page.getByRole('log').locator('.message-row').filter({ hasText: '다시 보낼 논의' });
  await expect(row).toHaveAttribute('data-status', 'UNKNOWN');
  const pending = await page.evaluate(id => JSON.parse(sessionStorage.getItem(`relay.pending.${id}`) ?? '[]')[0], user.userId);
  await page.getByRole('button', { name: '저장 여부 확인', exact: true }).click();
  await expect(row).toContainText('아직 저장된 메시지를 찾지 못했습니다.');
  expect((await call(request, user, `/api/rooms/${room.id}/messages`)).messages).toHaveLength(0);
  await expect(page.getByLabel('메시지', { exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '다시 보내기', exact: true }).click();
  await expect(row).toHaveAttribute('data-status', 'PERSISTED');
  const history = await call(request, user, `/api/rooms/${room.id}/messages`);
  expect(history.messages).toHaveLength(1);
  expect(history.messages[0].clientMessageId).toBe(pending.clientMessageId);
});

test('작은 모바일 화면에서도 가입 버튼까지 스크롤해 계정을 만든다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  await page.getByRole('tab', { name: '계정 만들기' }).click();
  await page.mouse.wheel(0, 700);
  const submit = page.getByRole('button', { name: '계정 만들고 시작하기' });
  await expect.poll(async () => submit.evaluate(e => e.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
  await page.getByLabel('닉네임', { exact: true }).fill('작은 화면 팀원');
  await page.getByLabel('이메일').fill(`${crypto.randomUUID()}@example.com`);
  await page.getByLabel('비밀번호').fill('Password123!');
  await submit.click();
  await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
