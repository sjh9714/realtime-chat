"""측정 환경을 기록한다. 스택이 떠 있는 동안 run-story.sh 가 한 번 부른다."""
import json
import os
import platform
import subprocess
import sys
from datetime import datetime, timezone

out, story, runs, before_commit = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]


def sh(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True, check=False).stdout.strip()


def limits(name):
    raw = sh("docker", "inspect", name, "--format",
             "{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.Config.Image}} {{.Image}}")
    nano, mem, image, digest = raw.split()
    return {"cpus": int(nano) / 1e9, "memoryBytes": int(mem), "image": image, "imageId": digest}


names = ("app-1", "app-2", "postgres", "redis", "kafka", "gateway")
env = {
    "date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    "revision": sh("git", "rev-parse", "HEAD"),
    "uncommittedTrackedChanges": sh("git", "status", "--porcelain", "--untracked-files=no"),
    "story": story,
    "beforeCommits": before_commit.split(),
    "membersPerRoom": os.environ.get("BENCH_MEMBERS_PER_ROOM"),
    "repetitions": runs,
    "warmup": "같은 측정 1회(run-0), 요약에서 제외",
    "machine": {
        "cpu": sh("sysctl", "-n", "machdep.cpu.brand_string"),
        "cores": int(sh("sysctl", "-n", "hw.ncpu")),
        "memoryBytes": int(sh("sysctl", "-n", "hw.memsize")),
        "os": f"{platform.system()} {platform.release()} {platform.machine()}",
    },
    "dockerVm": sh("docker", "info", "--format",
                   "{{.ServerVersion}}; CPUs={{.NCPU}}; Memory={{.MemTotal}}"),
    "containers": {n: limits(f"chat-bench-{n}") for n in names},
    "java": sh("docker", "exec", "chat-bench-app-1", "java", "--version").splitlines()[0],
    "postgres": sh("docker", "exec", "chat-bench-postgres", "psql", "-U", "chat", "-d", "chat",
                   "-At", "-c", "select version()"),
    "postgresSettings": dict(
        line.split("|", 1) for line in sh(
            "docker", "exec", "chat-bench-postgres", "psql", "-U", "chat", "-d", "chat", "-At", "-c",
            "select name, setting from pg_settings where name in "
            "('max_connections','shared_buffers','synchronous_commit','fsync')").splitlines()),
    "redis": sh("docker", "exec", "chat-bench-redis", "redis-server", "--version"),
    "node": sh("node", "--version"),
    "appSettings": {"instances": 2, "profile": "e2e", "logLevel": "INFO",
                    "rateLimit": "사용자당 초당 10건 (기본값)"},
    "storage": "PostgreSQL 데이터는 컨테이너 쓰기 계층(/pgdata), Kafka 로그와 Redis /data 는 tmpfs. 이름 붙은 볼륨 없음",
    "loadGenerator": "Node 스크립트를 같은 맥의 호스트에서 실행 (컨테이너 제한 밖)",
}

with open(out, "w", encoding="utf-8") as f:
    json.dump(env, f, ensure_ascii=False, indent=2)
print("environment ->", out)
