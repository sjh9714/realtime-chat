// 연결이 끊겼다 붙은 사람이 놓친 메시지를 센다.
//
//   node scripts/bench/reconnect-gap.mjs <결과 파일.json>
//
// 한 명이 메시지 120건을 15초 동안 보낸다. 받는 사람 10명은 저마다 다른 시점에 5초씩 연결이
// 끊겼다가 다시 붙는다. 다시 붙은 뒤 실시간 메시지만 받는 경우와, 마지막으로 받은 메시지
// 번호 이후를 한 번 더 조회해 채우는 경우를 같은 실행에서 함께 센다.
import { writeFileSync } from "node:fs";
import { connect, createGroupRoom, psql, request, runLabel, signUp, sleep } from "./lib.mjs";

const out = process.argv[2];
const RECEIVERS = 10;
const TOTAL = 120;
const INTERVAL_MS = 125;
const OFFLINE_MS = 5000;

const label = runLabel("reconnect");
const sender = await signUp(label, "s");
const receivers = [];
for (let i = 0; i < RECEIVERS; i += 1) receivers.push(await signUp(label, i));
const room = await createGroupRoom(sender, receivers, `bench-${label}`);
const topic = `/topic/room.${room.id}`;

const state = receivers.map(() => ({ live: new Set(), backfill: new Set(), lastSeen: 0, overlap: 0, backfillCalls: 0 }));

async function attach(index) {
  const client = await connect(receivers[index], index % 2 === 0 ? "app-1" : "app-2");
  client.subscribe(topic, (message) => {
    if (!String(message.content).startsWith(`BENCH:${label}:`)) return;
    state[index].live.add(message.id);
    state[index].lastSeen = Math.max(state[index].lastSeen, message.id);
  });
  return client;
}

async function receiver(index) {
  let client = await attach(index);
  await sleep(1500 + index * 400); // 받는 사람마다 다른 시점에 끊긴다
  const lastSeenBeforeDrop = state[index].lastSeen;
  await client.close();
  await sleep(OFFLINE_MS);
  client = await attach(index);
  // 구독을 먼저 걸고 그다음에 빈 구간을 조회한다. 그 사이 도착한 메시지는 번호로 겹침을 걸러 낸다.
  await sleep(100);
  let after = lastSeenBeforeDrop;
  for (;;) {
    const page = await request("GET", `/api/rooms/${room.id}/messages/sync?afterMessageId=${after}&limit=100`, {
      token: receivers[index].token,
    });
    state[index].backfillCalls += 1;
    const items = page.messages ?? [];
    for (const message of items) {
      if (!String(message.content).startsWith(`BENCH:${label}:`)) continue;
      state[index].backfill.add(message.id);
      after = Math.max(after, message.id);
    }
    if (!page.hasMore || items.length === 0) break;
  }
  return client;
}

const senderClient = await connect(sender, "app-1");
const receiverTasks = receivers.map((_, index) => receiver(index));
await sleep(800);
for (let seq = 0; seq < TOTAL; seq += 1) {
  senderClient.send(room.id, `BENCH:${label}:${seq}`);
  await sleep(INTERVAL_MS);
}
const clients = await Promise.all(receiverTasks);
await sleep(4000);

const storedIds = psql(`select id from messages where content like 'BENCH:${label}:%' order by id`)
  .split("\n").filter(Boolean).map(Number);
const perReceiver = state.map((s) => {
  const merged = new Set([...s.live, ...s.backfill]);
  const overlap = [...s.backfill].filter((id) => s.live.has(id)).length;
  return {
    missedWithLiveOnly: storedIds.filter((id) => !s.live.has(id)).length,
    missedAfterBackfill: storedIds.filter((id) => !merged.has(id)).length,
    filledByBackfill: [...s.backfill].filter((id) => !s.live.has(id)).length,
    receivedTwiceAndDeduplicated: overlap,
    backfillCalls: s.backfillCalls,
  };
});
const sum = (key) => perReceiver.reduce((total, row) => total + row[key], 0);
const result = {
  receivers: RECEIVERS,
  sent: TOTAL,
  stored: storedIds.length,
  offlineMs: OFFLINE_MS,
  expectedDeliveries: storedIds.length * RECEIVERS,
  missedWithLiveOnly: sum("missedWithLiveOnly"),
  missedAfterBackfill: sum("missedAfterBackfill"),
  filledByBackfill: sum("filledByBackfill"),
  receivedTwiceAndDeduplicated: sum("receivedTwiceAndDeduplicated"),
  perReceiver,
};

await Promise.all([...clients, senderClient].map((client) => client.close()));
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ ...result, perReceiver: undefined }));
