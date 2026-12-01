// 저장에 실패한 메시지가 다른 사람 화면에 보이는지 센다.
//
//   node scripts/bench/persist-order.mjs <결과 파일.json>
//
// 방 하나에 10명이 두 앱에 나뉘어 접속한다. 한 명이 메시지 100건을 보내는데 그중 절반은
// DB 가 받지 않는 내용이다. 실패를 코드가 아니라 DB 트리거로 넣기 때문에 수정 전 코드와
// 지금 코드를 같은 방법으로 잴 수 있다.
import { writeFileSync } from "node:fs";
import { connect, createGroupRoom, psql, runLabel, signUp, sleep } from "./lib.mjs";

const out = process.argv[2];
const MEMBERS = 10;
const PAIRS = 50; // 저장되는 메시지 50건, 저장이 거부되는 메시지 50건
const INTERVAL_MS = 125;

psql(`
  CREATE OR REPLACE FUNCTION bench_reject_insert() RETURNS trigger AS $fn$
  BEGIN RAISE EXCEPTION 'bench: injected persist failure'; END $fn$ LANGUAGE plpgsql;
  DROP TRIGGER IF EXISTS bench_reject_marked ON messages;
  CREATE TRIGGER bench_reject_marked BEFORE INSERT ON messages
    FOR EACH ROW WHEN (NEW.content LIKE 'BENCH-FAIL:%') EXECUTE FUNCTION bench_reject_insert();
`);

const label = runLabel("persist");
const users = [];
for (let i = 0; i < MEMBERS; i += 1) users.push(await signUp(label, i));
const room = await createGroupRoom(users[0], users.slice(1), `bench-${label}`);

const seenBy = new Map(); // 내용 -> 받은 사람 수 (보낸 사람 제외)
const statusCounts = {};
const clients = [];
for (let i = 0; i < MEMBERS; i += 1) {
  const client = await connect(users[i], i % 2 === 0 ? "app-1" : "app-2");
  client.subscribe(`/topic/room.${room.id}`, (message) => {
    if (i === 0) return;
    seenBy.set(message.content, (seenBy.get(message.content) ?? 0) + 1);
  });
  if (i === 0) {
    for (const name of ["ack", "error", "persisted"]) {
      client.subscribe(`/user/queue/messages/${name}`, () => {
        statusCounts[name] = (statusCounts[name] ?? 0) + 1;
      });
    }
  }
  clients.push(client);
}
await sleep(500);

const ok = [];
const fail = [];
for (let seq = 0; seq < PAIRS; seq += 1) {
  fail.push(`BENCH-FAIL:${label}:${seq}`);
  clients[0].send(room.id, fail.at(-1));
  await sleep(INTERVAL_MS);
  ok.push(`BENCH-OK:${label}:${seq}`);
  clients[0].send(room.id, ok.at(-1));
  await sleep(INTERVAL_MS);
}

// 저장 실패는 재시도 뒤에야 포기되므로, 정상 메시지가 모두 저장될 때까지 기다린다.
const stored = (prefix) => Number(psql(`select count(*) from messages where content like '${prefix}:${label}:%'`));
const deadline = Date.now() + 300_000;
while (stored("BENCH-OK") < PAIRS && Date.now() < deadline) await sleep(1000);
await sleep(3000);

const receivers = MEMBERS - 1;
const count = (contents, test) => contents.filter((content) => test(seenBy.get(content) ?? 0)).length;
const result = {
  members: MEMBERS,
  receivers,
  sentStorable: PAIRS,
  sentRejectedByDatabase: PAIRS,
  storedStorable: stored("BENCH-OK"),
  storedRejected: stored("BENCH-FAIL"),
  // 핵심 값. DB 에 없는데 다른 사람 화면에 보인 메시지 수
  rejectedMessagesShownToOthers: count(fail, (n) => n > 0),
  rejectedDeliveries: fail.reduce((sum, content) => sum + (seenBy.get(content) ?? 0), 0),
  storableMessagesShownToEveryone: count(ok, (n) => n === receivers),
  storableDeliveries: ok.reduce((sum, content) => sum + (seenBy.get(content) ?? 0), 0),
  expectedStorableDeliveries: PAIRS * receivers,
  senderStatusFrames: statusCounts,
};

await Promise.all(clients.map((client) => client.close()));
psql("DROP TRIGGER IF EXISTS bench_reject_marked ON messages");
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
