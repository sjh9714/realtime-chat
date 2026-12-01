// 저장소에 묶어 둔 전달 측정 원본을 풀어서 검증기로 다시 확인한다.
//
//   node scripts/bench/validate-fanout.mjs <run 폴더> [run 폴더...]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

for (const dir of process.argv.slice(2)) {
  const work = mkdtempSync(join(tmpdir(), "fanout-"));
  try {
    for (const name of readdirSync(dir)) {
      if (name.endsWith(".jsonl.gz")) {
        writeFileSync(join(work, name.slice(0, -3)), gunzipSync(readFileSync(join(dir, name))));
      } else {
        copyFileSync(join(dir, name), join(work, name));
      }
    }
    execFileSync("node", ["scripts/validate-delivery-evidence.mjs", "--artifact-dir", work], { stdio: "inherit" });
    console.log(`검증 통과: ${dir}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
