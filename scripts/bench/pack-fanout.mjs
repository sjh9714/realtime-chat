// 전달 측정 원본을 저장소에 넣을 수 있게 정리한다.
//
//   node scripts/bench/pack-fanout.mjs <run 폴더>
//
// 측정용 사용자의 로그인 토큰을 지우고, 줄 단위 원본(JSONL)을 gzip 으로 묶는다.
// 다시 검증할 때는 scripts/bench/validate-fanout.mjs 가 풀어서 검증기에 넘긴다.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const dir = process.argv[2];
const scrub = (value) => {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        /token|authorization|password/i.test(key) ? "<지움>" : key === "cwd" ? "<저장소 루트>" : scrub(inner),
      ]),
    );
  }
  return typeof value === "string" && /^eyJ[\w-]+\.[\w-]+\./.test(value) ? "<지움>" : value;
};

for (const name of readdirSync(dir)) {
  const path = join(dir, name);
  if (name.endsWith(".jsonl")) {
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.stringify(scrub(JSON.parse(line))));
    writeFileSync(`${path}.gz`, gzipSync(`${lines.join("\n")}\n`));
    rmSync(path);
  } else if (name.endsWith(".json")) {
    writeFileSync(path, `${JSON.stringify(scrub(JSON.parse(readFileSync(path, "utf8"))), null, 2)}\n`);
  }
}
