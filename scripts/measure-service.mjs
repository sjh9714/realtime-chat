/** Local closed-loop workload. Raw samples contain timings/statuses, never credentials. */
import { Client } from '../web/node_modules/@stomp/stompjs/esm6/index.js';
import WebSocket from '../web/node_modules/ws/wrapper.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, platform, arch } from 'node:os';
import { performance } from 'node:perf_hooks';
const base = process.env.BENCH_API_URL ?? 'http://localhost:18083';
const db = process.env.BENCH_DB_CONTAINER ?? 'chat-v1-postgres-1';
const output = process.env.BENCH_OUTPUT ?? `artifacts/service-measure-${Date.now()}`;
if (existsSync(`${output}/environment.json`)) throw new Error('Evidence already exists; choose a new BENCH_OUTPUT directory.');
const pg = query => execFileSync('docker', ['exec', db, 'psql', '-U', 'chat', '-d', 'chat', '-At', '-c', query], { encoding: 'utf8' }).trim();
mkdirSync(output, { recursive: true });
pg('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
const metadata = { date: new Date().toISOString(), revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), patch: execFileSync('git', ['diff', '--stat'], { encoding: 'utf8' }).trim(), node: process.version, machine: { platform: platform(), arch: arch(), cpu: cpus()[0].model, cores: cpus().length, memory: totalmem() }, postgres: pg('SELECT version()'), workload: '4 private rooms, 12 users, 3 users per room; 50 seed messages per room; each worker sends 1 STOMP message and reads room list + sync history each iteration; closed loop, no think time', stages: [1, 4, 12], iterationsPerWorker: 100, repetitions: 3, warmup: 'same workload, run 0 excluded', queryStats: 'per measured run; includes all application SQL, excludes setup; pg_stat_activity sampled about every 100ms; sampling may miss shorter waits' };
metadata.containerRuntime = {
  docker: execFileSync('docker', ['info', '--format', '{{.ServerVersion}}; CPUs={{.NCPU}}; Memory={{.MemTotal}}'], { encoding: 'utf8' }).trim(),
  appImage: execFileSync('docker', ['inspect', db.replace('-postgres-', '-app-'), '--format', '{{.Image}}'], { encoding: 'utf8' }).trim(),
  java: execFileSync('docker', ['exec', db.replace('-postgres-', '-app-'), 'java', '--version'], { encoding: 'utf8' }).trim(),
};
writeFileSync(`${output}/environment.json`, JSON.stringify(metadata, null, 2));
async function http(path, user, data, method = data === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user.token}` } : {}) }, body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(10000) });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}
async function required(path, user, data, method) { const r = await http(path, user, data, method); if (r.status >= 300) throw new Error(`setup ${path}: ${r.status}`); return r.body; }
function sampleLocks() {
  const values = []; let timer; let active = true;
  const sample = () => {
    const child = spawn('docker', ['exec', db, 'psql', '-U', 'chat', '-d', 'chat', '-At', '-c', "select json_build_object('at',clock_timestamp(),'active',count(*) filter(where state='active'),'lockWaiters',count(*) filter(where wait_event_type='Lock')) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()"]);
    let result = ''; child.stdout.on('data', b => result += b);
    child.on('close', code => { if (code === 0) try { values.push(JSON.parse(result)); } catch {} if (active) timer = setTimeout(sample, 100); });
  };
  sample(); return () => { active = false; clearTimeout(timer); return values; };
}
async function socket(user, room) {
  const awaiting = new Map(); let received = 0;
  const client = new Client({ webSocketFactory: () => new WebSocket(base.replace('http', 'ws') + '/ws'), connectHeaders: { Authorization: `Bearer ${user.token}` }, reconnectDelay: 0, heartbeatIncoming: 0, heartbeatOutgoing: 0 });
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('STOMP connect timeout')), 10000);
    client.onConnect = () => {
      clearTimeout(deadline);
      client.subscribe('/user/queue/messages/persisted', frame => { const m = JSON.parse(frame.body); awaiting.get(m.clientMessageId)?.(201); });
      client.subscribe('/user/queue/messages/error', frame => { const m = JSON.parse(frame.body); awaiting.get(m.clientMessageId)?.(m.code === 'CONFLICT' ? 409 : 500); });
      client.subscribe(`/topic/room.${room}`, () => received++);
      // A REST probe confirms that room subscriptions are active before measurement.
      resolve();
    };
    client.onStompError = () => reject(new Error('STOMP rejected'));
    client.activate();
  });
  await required(`/api/rooms/${room}/messages`, user, { roomId: room, clientMessageId: crypto.randomUUID(), content: '구독 확인', type: 'TEXT' });
  for (let n = 0; n < 50 && !received; n++) await new Promise(r => setTimeout(r, 20));
  if (!received) throw new Error('room subscription not observed');
  return { send: () => new Promise(resolve => {
    const key = crypto.randomUUID();
    const timer = setTimeout(() => { awaiting.delete(key); resolve(0); }, 10000);
    awaiting.set(key, status => { clearTimeout(timer); awaiting.delete(key); resolve(status); });
    client.publish({ destination: '/app/chat.send', body: JSON.stringify({ roomId: room, clientMessageId: key, content: '측정 중 팀 논의', type: 'TEXT' }) });
  }), close: () => client.deactivate() };
}
for (let run = 0; run <= 3; run++) {
  const users = [], rooms = [], clients = [], rows = [], stageDurations = [];
  for (let i = 0; i < 12; i++) users.push(await required('/api/auth/signup', null, { email: `${crypto.randomUUID()}@example.com`, password: 'LocalMeasure123!', nickname: `측정 팀원 ${i}` }));
  for (let r = 0; r < 4; r++) {
    const owner = users[r * 3]; const room = await required('/api/rooms/group', owner, { name: `측정 ${run} 그룹 ${r}` }); rooms.push(room.id);
    const invite = await required(`/api/rooms/${room.id}/invitations`, owner, {}, 'POST');
    for (let i = 1; i < 3; i++) await required(`/api/invitations/${invite.token}/join`, users[r * 3 + i], {}, 'POST');
    for (let i = 0; i < 50; i++) await required(`/api/rooms/${room.id}/messages`, owner, { roomId: room.id, clientMessageId: crypto.randomUUID(), content: `이전 논의 ${i}`, type: 'TEXT' });
  }
  try {
    for (let i = 0; i < 12; i++) clients.push(await socket(users[i], rooms[Math.floor(i / 3)]));
    const counts = JSON.parse(pg("select json_build_object('messages', (select count(*) from messages),'rooms',(select count(*) from chat_rooms),'users',(select count(*) from users))"));
    pg('SELECT pg_stat_statements_reset()');
    const stop = sampleLocks();
    for (const concurrency of metadata.stages) {
      const started = performance.now();
      await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
        const user = users[worker], room = rooms[Math.floor(worker / 3)];
        async function timed(operation, fn) {
          const t = performance.now(); let status;
          try { status = await fn(); } catch { status = 0; }
          rows.push({ run, concurrency, worker, operation, status, outcome: status >= 200 && status < 300 ? 'success' : [409, 410, 429].includes(status) ? 'business_rejection' : 'system_error', durationMs: performance.now() - t });
        }
        for (let i = 0; i < metadata.iterationsPerWorker; i++) {
          await timed('stomp_save_ack', () => clients[worker].send());
          await timed('room_list_http', async () => (await http('/api/rooms', user)).status);
          await timed('history_sync_http', async () => (await http(`/api/rooms/${room}/messages/sync?afterMessageId=0&limit=100`, user)).status);
        }
      }));
      const stage = { run, concurrency, elapsedMs: performance.now() - started, requests: rows.filter(r => r.concurrency === concurrency).length };
      stageDurations.push(stage); console.log(JSON.stringify(stage));
    }
    const locks = stop();
    const queries = pg("select coalesce(json_agg(t),'[]') from (select query,calls,rows,total_exec_time,mean_exec_time,shared_blks_hit,shared_blks_read from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and query not like '%pg_stat_%' order by total_exec_time desc limit 30)t");
    writeFileSync(`${output}/run-${run}.json`, JSON.stringify({ countsBefore: counts, samples: rows, stageDurations, lockSamples: locks, queries: JSON.parse(queries) }, null, 2));
  } finally { await Promise.all(clients.map(c => c.close())); }
}
