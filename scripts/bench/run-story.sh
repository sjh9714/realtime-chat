#!/bin/bash
#
# 이야기 하나를 측정한다. 스택을 새로 띄우고 워밍업 1회(run-0) 뒤 본측정을 RUNS 회 돌려
# 원본을 근거 폴더에 남긴다. 수정 전 커밋을 주면 그 코드를 먼저 같은 조건에서 잰다. 여러 개를 줄 수 있다.
#
#   scripts/bench/run-story.sh <근거 폴더> <이야기> [수정 전 커밋...]
#
# 이야기
#   fanout             서버 2대에 나뉜 50명에게 메시지 100건이 빠짐없이 도착하는지
#   persist-order      저장에 실패한 메시지가 다른 사람 화면에 보이는지
#   reconnect-gap      끊겼다 붙은 사람이 놓친 메시지가 채워지는지
#   room-list-queries  채팅방 목록 조회 한 번에 나가는 SQL 문 수
#
# 예
#   scripts/bench/run-story.sh docs/evidence/2026-12-01-persist-order persist-order ec3429c
set -euo pipefail

OUT="$1"; STORY="$2"; shift 2
BEFORE_COMMITS=("$@")
RUNS="${RUNS:-3}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

COMPOSE=(docker compose -p chat-bench -f compose.bench.yml)
export BENCH_BASE_URL="http://127.0.0.1:18090"

# 측정 스택에서만 쓰고 버리는 값이다. 어디에도 저장하지 않는다.
export CHAT_DB_PASSWORD="bench-$(openssl rand -hex 8)"
export JWT_SECRET="$(openssl rand -hex 32)"

if [ -e "$OUT/environment.json" ]; then
    echo "[ERROR] 근거가 이미 있습니다. 새 폴더를 지정하세요: $OUT" >&2
    exit 1
fi
mkdir -p "$OUT"

WORK="$(mktemp -d)"
cleanup() { "${COMPOSE[@]}" down --remove-orphans >/dev/null 2>&1 || true; }
trap 'cleanup; rm -rf "$WORK"' EXIT

VARIANTS=()
for commit in ${BEFORE_COMMITS[@]+"${BEFORE_COMMITS[@]}"}; do
    mkdir -p "$WORK/$commit"
    git archive "$commit" | tar -x -C "$WORK/$commit"
    VARIANTS+=("before-$commit")
done
VARIANTS+=(after)

run_once() {
    local dir="$1" run="$2"
    case "$STORY" in
        fanout)
            node scripts/ws-delivery-runner.mjs \
                --base "$BENCH_BASE_URL" \
                --ws "ws://127.0.0.1:18090/ws/app-1,ws://127.0.0.1:18090/ws/app-2" \
                --rooms 1 --users-per-room 50 \
                --messages-per-user 50 --senders 2 --senders-per-room 2 \
                --send-interval-ms 125 \
                --subscribe-receipt-timeout-ms 5000 \
                --status-subscribe-settle-ms 250 \
                --drain-ms 5000 \
                --out-dir "$dir/run-$run" > "$dir/run-$run.log" 2>&1
            node scripts/validate-delivery-evidence.mjs --artifact-dir "$dir/run-$run" >> "$dir/run-$run.log" 2>&1
            node scripts/bench/pack-fanout.mjs "$dir/run-$run"
            # 로그에 찍힌 이 장비의 절대 경로를 지운다.
            sed -i.bak "s#$ROOT/##g" "$dir/run-$run.log" && rm -f "$dir/run-$run.log.bak"
            ;;
        persist-order|reconnect-gap|room-list-queries)
            node "scripts/bench/$STORY.mjs" "$dir/run-$run.json" > "$dir/run-$run.log" 2>&1
            ;;
        *)
            echo "[ERROR] 모르는 이야기: $STORY" >&2; exit 1 ;;
    esac
}

for variant in "${VARIANTS[@]}"; do
    if [ "$variant" = after ]; then export APP_BUILD_CONTEXT=.; else export APP_BUILD_CONTEXT="$WORK/${variant#before-}"; fi
    echo "=== [$variant]"
    cleanup
    "${COMPOSE[@]}" up -d --build --wait gateway >/dev/null
    # 포트가 열린 뒤에도 Kafka 컨슈머가 파티션을 받기까지 몇 초가 걸린다.
    for _ in $(seq 1 60); do
        curl -fsS "$BENCH_BASE_URL/gateway-health" >/dev/null 2>&1 && break
        sleep 1
    done
    sleep 15
    mkdir -p "$OUT/$variant"
    for run in $(seq 0 "$RUNS"); do
        echo "--- [$variant] run-$run"
        run_once "$OUT/$variant" "$run" || { echo "[ERROR] run-$run 실패"; tail -8 "$OUT/$variant/run-$run.log"; exit 1; }
    done
    if [ "$variant" = after ]; then
        python3 -I scripts/bench/record-environment.py "$OUT/environment.json" "$STORY" "$RUNS" "${BEFORE_COMMITS[*]:-}"
    fi
done

node scripts/bench/summarize.mjs "$OUT" "$STORY"
echo "=== 완료: $OUT/summary.json"
