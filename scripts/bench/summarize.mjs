// 근거 폴더의 회차별 결과를 읽어 summary.json 을 만든다. run-0 은 워밍업이라 뺀다.
//
//   node scripts/bench/summarize.mjs <근거 폴더> <이야기>
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [root, story] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const DROP = new Set(["perReceiver", "samples"]);
const slim = (value) =>
  Array.isArray(value)
    ? value.map(slim)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !DROP.has(key)).map(([key, inner]) => [key, slim(inner)]))
      : value;

const result = { evidence: root.split("/").filter(Boolean).at(-1), story, variants: {} };
for (const variant of readdirSync(root).filter((name) => statSync(join(root, name)).isDirectory()).sort()) {
  const runs = [];
  for (let run = 1; ; run += 1) {
    const file = story === "fanout" ? join(root, variant, `run-${run}`, "summary.json") : join(root, variant, `run-${run}.json`);
    if (!existsSync(file)) break;
    runs.push({ run, ...slim(read(file)) });
  }
  result.variants[variant] = { runs };
}
writeFileSync(join(root, "summary.json"), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 1).slice(0, 3500));
