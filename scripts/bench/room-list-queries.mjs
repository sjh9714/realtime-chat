// 채팅방 목록을 한 번 조회할 때 DB 에 나가는 SQL 문 수와 걸린 시간을 잰다.
//
//   node scripts/bench/room-list-queries.mjs <결과 파일.json>
//
// 방이 10개인 사용자와 50개인 사용자를 만들고, 방마다 메시지를 하나씩 넣어 둔다.
// SQL 문 수는 앱이 아니라 PostgreSQL(pg_stat_statements)에서 세기 때문에
// 수정 전 코드와 지금 코드를 같은 방법으로 잴 수 있다.
import { writeFileSync } from "node:fs";
import { connect, createGroupRoom, psql, request, runLabel, signUp, sleep } from "./lib.mjs";

const out = process.argv[2];
const ROOM_COUNTS = [10, 50];
const VIEWERS = 10;
// 방마다 들어 있는 사람 수. 목록을 조회하는 10명 외의 사람으로 채운다.
const MEMBERS_PER_ROOM = Number(process.env.BENCH_MEMBERS_PER_ROOM ?? 11);

psql("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
// 조회 한 번 동안 실행된 SQL 문 수와 DB 가 돌려준 행 수
const statements = () => {
  const [calls, rows] = psql("select coalesce(sum(calls), 0), coalesce(sum(rows), 0) from pg_stat_statements where query ~* '^\\s*(select|insert|update|delete)' and query !~* 'pg_stat_statements|pg_catalog'").split("|").map(Number);
  return { calls, rows };
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function measureOnce(viewer) {
  psql("select pg_stat_statements_reset()");
  const started = performance.now();
  const rooms = await request("GET", "/api/rooms", { token: viewer.token });
  const elapsed = performance.now() - started;
  const { calls, rows } = statements();
  return { rooms: rooms.length, statements: calls, rowsRead: rows, ms: Number(elapsed.toFixed(2)) };
}

const result = { viewersPerCase: VIEWERS, membersPerRoom: MEMBERS_PER_ROOM, cases: [] };
for (const roomCount of ROOM_COUNTS) {
  const label = runLabel(`rooms${roomCount}`);
  const owner = await signUp(label, "o");
  const viewers = [];
  for (let i = 0; i < VIEWERS; i += 1) viewers.push(await signUp(label, i));
  const others = [];
  for (let i = 0; i < MEMBERS_PER_ROOM - VIEWERS - 1; i += 1) others.push(await signUp(label, `m${i}`));
  const rooms = [];
  for (let i = 0; i < roomCount; i += 1) rooms.push(await createGroupRoom(owner, [...viewers, ...others], `bench-${label}-${i}`));

  const client = await connect(owner, "app-1");
  for (const room of rooms) {
    client.send(room.id, `BENCH:${label}:${room.id}`);
    await sleep(125);
  }
  const stored = () => Number(psql(`select count(*) from messages where content like 'BENCH:${label}:%'`));
  const deadline = Date.now() + 60_000;
  while (stored() < roomCount && Date.now() < deadline) await sleep(500);
  await client.close();
  if (stored() !== roomCount) throw new Error(`messages not stored: ${stored()}/${roomCount}`);

  // 사용자마다 첫 조회(캐시가 비어 있음)와 두 번째 조회(캐시가 있으면 적중)를 잰다.
  const first = [];
  const second = [];
  for (const viewer of viewers) {
    first.push(await measureOnce(viewer));
    second.push(await measureOnce(viewer));
  }
  if (first.some((row) => row.rooms !== roomCount)) throw new Error("room list size mismatch");
  result.cases.push({
    rooms: roomCount,
    firstCall: {
      statementsMedian: median(first.map((row) => row.statements)),
      statementsRange: [Math.min(...first.map((row) => row.statements)), Math.max(...first.map((row) => row.statements))],
      rowsReadMedian: median(first.map((row) => row.rowsRead)),
      msMedian: median(first.map((row) => row.ms)),
    },
    secondCall: {
      statementsMedian: median(second.map((row) => row.statements)),
      statementsRange: [Math.min(...second.map((row) => row.statements)), Math.max(...second.map((row) => row.statements))],
      rowsReadMedian: median(second.map((row) => row.rowsRead)),
      msMedian: median(second.map((row) => row.ms)),
    },
    samples: { first, second },
  });
}

writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result.cases.map(({ samples, ...rest }) => rest)));
