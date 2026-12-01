// 측정 스크립트가 함께 쓰는 도구. 떠 있는 측정 스택(compose.bench.yml)을 대상으로 한다.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

export const BASE = process.env.BENCH_BASE_URL ?? "http://127.0.0.1:18090";
export const WS = BASE.replace(/^http/, "ws");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function request(method, path, { token, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

export async function signUp(label, index) {
  return request("POST", "/api/auth/signup", {
    body: { email: `${label}-${index}@example.com`, password: "password123", nickname: `${label.slice(0, 12)}-${index}` },
  });
}

export async function createGroupRoom(owner, members, name) {
  return request("POST", "/api/rooms/group", {
    token: owner.token,
    body: { name, memberIds: members.map((user) => user.userId) },
  });
}

export function psql(query) {
  return execFileSync(
    "docker",
    ["exec", "chat-bench-postgres", "psql", "-U", "chat", "-d", "chat", "-At", "-v", "ON_ERROR_STOP=1", "-c", query],
    { encoding: "utf8" },
  ).trim();
}

function frame(command, headers, body = "") {
  const lines = [command, ...Object.entries(headers).map(([key, value]) => `${key}:${value}`)];
  return `${lines.join("\n")}\n\n${body}\0`;
}

function parse(raw) {
  const separator = raw.indexOf("\n\n");
  const head = separator >= 0 ? raw.slice(0, separator) : raw;
  const body = separator >= 0 ? raw.slice(separator + 2) : "";
  const [command, ...lines] = head.split("\n");
  const headers = Object.fromEntries(
    lines.filter((line) => line.includes(":")).map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)]),
  );
  return { command, headers, body };
}

/** STOMP 클라이언트 하나. instance 는 "app-1" 또는 "app-2" 다. */
export function connect(user, instance) {
  const socket = new WebSocket(`${WS}/ws/${instance}`);
  const handlers = new Map();
  let nextId = 0;
  const client = {
    user,
    instance,
    subscribe(destination, onMessage) {
      const id = `sub-${nextId++}`;
      handlers.set(id, onMessage);
      socket.send(frame("SUBSCRIBE", { id, destination }));
    },
    send(roomId, content, clientMessageId = randomUUID()) {
      socket.send(
        frame(
          "SEND",
          { destination: "/app/chat.send", "content-type": "application/json" },
          JSON.stringify({ clientMessageId, roomId, content, type: "TEXT" }),
        ),
      );
      return clientMessageId;
    },
    close() {
      return new Promise((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) return resolve();
        socket.addEventListener("close", () => resolve(), { once: true });
        socket.close();
      });
    },
  };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`STOMP CONNECT timeout: ${instance}`)), 10_000);
    socket.addEventListener("open", () =>
      socket.send(frame("CONNECT", { "accept-version": "1.2", Authorization: `Bearer ${user.token}` })),
    );
    socket.addEventListener("error", () => reject(new Error(`WebSocket error: ${instance}`)));
    socket.addEventListener("message", (event) => {
      for (const raw of String(event.data).split("\0").map((part) => part.trim()).filter(Boolean)) {
        const parsed = parse(raw);
        if (parsed.command === "CONNECTED") {
          clearTimeout(timer);
          resolve(client);
        } else if (parsed.command === "MESSAGE") {
          const handler = handlers.get(parsed.headers.subscription);
          if (handler) handler(JSON.parse(parsed.body), parsed.headers);
        } else if (parsed.command === "ERROR") {
          reject(new Error(`STOMP ERROR: ${parsed.body.slice(0, 200)}`));
        }
      }
    });
  });
}

export function runLabel(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
}
