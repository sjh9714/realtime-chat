import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

async function signup(page: Page, name: string) {
  await page.getByRole('tab', { name: '계정 만들기' }).click();
  await page.getByLabel('닉네임', { exact: true }).fill(name);
  await page.getByLabel('이메일').fill(`${crypto.randomUUID()}@example.com`);
  await page.getByLabel('비밀번호').fill('Password123!');
  await page.getByRole('button', { name: '계정 만들고 시작하기' }).click();
  await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible();
}
async function send(page: Page, content: string) {
  await expect(page.getByLabel('메시지', { exact: true })).toBeEnabled();
  await page.getByLabel('메시지', { exact: true }).fill(content);
  await page.getByRole('button', { name: '보내기', exact: true }).click();
  await expect(page.locator('.message-row').filter({ hasText: content })).toHaveAttribute('data-status', 'PERSISTED');
}
async function sidebar(page: Page) {
  const open = page.getByRole('button', { name: '대화 목록', exact: true });
  if (await open.isVisible()) await open.click();
}

test('그룹 생성부터 초대, 대화, 강퇴, 방장 이전과 마지막 퇴장까지', async ({ page, browser }, info) => {
  await page.goto('/');
  await signup(page, '방장');
  await sidebar(page);
  await page.getByLabel('그룹 이름').fill('함께 공부하는 방');
  await page.getByRole('button', { name: '그룹 만들기' }).click();
  await send(page, '처음 참여하는 사람도 이 논의를 볼 수 있어요');
  if (info.project.name === 'mobile') await expect(page.getByLabel('그룹 이름')).toBeHidden();
  const manage = page.getByRole('button', { name: '구성원 관리' });
  await manage.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.getByRole('dialog').evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(manage).toBeFocused();
  await manage.click();
  await page.getByRole('button', { name: '새 초대 링크 발급' }).click();
  const invite = await page.getByLabel('초대 링크', { exact: true }).inputValue();
  const context = await browser.newContext({ viewport: page.viewportSize()! });
  const member = await context.newPage();
  try {
    await member.goto(invite);
    await signup(member, '팀원');
    await expect(member.getByText('참여 전 대화까지 전체 기록을 볼 수 있습니다.')).toBeVisible();
    await member.getByRole('button', { name: '초대 수락하고 참여' }).click();
    await expect(member.getByRole('log').getByText('처음 참여하는 사람도 이 논의를 볼 수 있어요')).toBeVisible();
    await send(member, '반가워요');
    await page.getByRole('button', { name: '관리 닫기' }).click();
    await expect(page.getByRole('log').getByText('반가워요')).toBeVisible();
    await expect(page.getByLabel('읽지 않은 메시지 1개')).toHaveCount(0);
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    await page.screenshot({ path: `artifacts/group-chat-${info.project.name}.png` });
    const a11y = await new AxeBuilder({ page }).analyze();
    expect(a11y.violations.filter(v => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
    await page.getByRole('button', { name: '구성원 관리' }).click();
    await expect(page.getByRole('button', { name: '팀원 내보내기', exact: true })).toBeVisible();
    await page.screenshot({ path: `artifacts/group-management-${info.project.name}.png`, animations: 'disabled' });
    const dialogA11y = await new AxeBuilder({ page }).analyze();
    expect(dialogA11y.violations.filter(v => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
    await page.getByRole('button', { name: '팀원 내보내기', exact: true }).click();
    await expect(member.getByText('이 대화방의 참여가 종료되었습니다.', { exact: false })).toBeVisible();
    await expect(member.getByText('반가워요', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '새 초대 링크 발급' }).click();
    await expect(page.getByLabel('초대 링크', { exact: true })).not.toHaveValue(invite);
    const nextInvite = await page.getByLabel('초대 링크', { exact: true }).inputValue();
    await member.goto(nextInvite);
    await member.getByRole('button', { name: '초대 수락하고 참여' }).click();
    await page.getByRole('button', { name: '팀원에게 방장 넘기기', exact: true }).click();
    await expect(page.getByText('현재 방장: 팀원')).toBeVisible();
    await page.getByRole('button', { name: '그룹에서 나가기' }).click();
    await expect(page.getByRole('heading', { name: '대화를 선택하거나 새로 시작하세요.' })).toBeVisible();
    await member.getByRole('button', { name: '구성원 관리' }).click();
    await member.getByRole('button', { name: '그룹에서 나가기' }).click();
    await expect(member.getByRole('heading', { name: '대화를 선택하거나 새로 시작하세요.' })).toBeVisible();
    expect(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally { await context.close(); }
});
