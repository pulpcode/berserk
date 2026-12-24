#!/usr/bin/env bash
set -euo pipefail

LAB_DIR="${LAB_DIR:-/tmp/axon-v1-lab}"
MIN_AVAIL_MIB="${MIN_AVAIL_MIB:-400}"

mem_avail_mib() {
  awk '/MemAvailable:/ {printf "%d\n", $2/1024}' /proc/meminfo
}

cmd="${1:-help}"
shift || true

case "$cmd" in
  mem)
    echo "{\"memAvailableMiB\":$(mem_avail_mib)}"
    ;;

  build)
    cd "$LAB_DIR"
    echo "[build] Building axon-v1-base..."
    t0=$(date +%s)
    docker build -f Dockerfile.base -t axon-v1-base:latest .
    t1=$(date +%s)
    echo "[build] Building axon-v1-cdp..."
    docker build -f Dockerfile.cdp -t axon-v1-cdp:latest .
    t2=$(date +%s)
    echo "[build] Building axon-v1-vnc-x11vnc..."
    docker build -f Dockerfile.vnc-x11vnc -t axon-v1-vnc-x11vnc:latest .
    t3=$(date +%s)
    echo "[build] Building axon-v1-vnc-tigervnc..."
    docker build -f Dockerfile.vnc-tigervnc -t axon-v1-vnc-tigervnc:latest .
    t4=$(date +%s)
    echo "[build] Done. Durations: base=$((t1-t0))s cdp=$((t2-t1))s x11vnc=$((t3-t2))s tigervnc=$((t4-t3))s"
    docker images --format 'table {{.Repository}}\t{{.Tag}}\t{{.Size}}' | grep -E 'REPOSITORY|axon-v1-'
    ;;

  images)
    docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep '^axon-v1-'
    ;;

  start)
    # Usage: remote-ops.sh start <name> <image> <port> [extra env like CDP_HEADLESS_SHELL=1]
    name="$1"
    image="$2"
    port="$3"
    extra_env="${4:-}"
    avail=$(mem_avail_mib)
    if [ "$avail" -lt "$MIN_AVAIL_MIB" ]; then
      echo "GUARD_TRIPPED: MemAvailable=${avail}MiB < ${MIN_AVAIL_MIB}MiB" >&2
      exit 42
    fi
    docker rm -f "$name" >/dev/null 2>&1 || true
    env_args=()
    if [ -n "$extra_env" ]; then
      env_args=(-e "$extra_env")
    fi
    docker run -d \
      --name "$name" \
      --label axon-v1-lab=true \
      --memory=640m \
      --memory-swap=640m \
      --shm-size=128m \
      --cpus=1.5 \
      -p "127.0.0.1:${port}:8080" \
      "${env_args[@]}" \
      "$image" >/dev/null
    # Wait for /health ready=true
    for i in $(seq 1 60); do
      if curl -fsS "http://127.0.0.1:${port}/health" 2>/dev/null | grep -q '"ready":true'; then
        echo "READY name=${name} port=${port} memAvailableMiB=$(mem_avail_mib)"
        exit 0
      fi
      sleep 0.5
    done
    echo "TIMEOUT waiting for ${name} on :${port}" >&2
    docker logs --tail 40 "$name" >&2 || true
    exit 1
    ;;

  stop)
    name="$1"
    docker rm -f "$name" >/dev/null 2>&1 || true
    echo "STOPPED name=${name} memAvailableMiB=$(mem_avail_mib)"
    ;;

  cleanup)
    ids=$(docker ps -aq --filter label=axon-v1-lab=true)
    if [ -n "$ids" ]; then
      docker rm -f $ids >/dev/null
    fi
    echo "CLEANED memAvailableMiB=$(mem_avail_mib)"
    ;;

  sample)
    # Usage: remote-ops.sh sample <duration_sec> <container1> [container2 ...]
    duration="$1"
    shift
    python3 - "$duration" "$@" <<'PY'
import json, subprocess, sys, time

duration = int(sys.argv[1])
names = sys.argv[2:]
samples = []
end_at = time.time() + duration

def parse_mem_mib(s):
    s = s.strip()
    if s.endswith('GiB'):
        return round(float(s[:-3]) * 1024, 2)
    if s.endswith('MiB'):
        return round(float(s[:-3]), 2)
    if s.endswith('KiB'):
        return round(float(s[:-3]) / 1024, 2)
    if s.endswith('B'):
        return round(float(s[:-1]) / (1024 * 1024), 4)
    return 0.0

def host_mem():
    out = {}
    with open('/proc/meminfo') as f:
        for line in f:
            k, v = line.split(':', 1)
            if k in ('MemTotal', 'MemAvailable', 'MemFree'):
                out[k] = round(int(v.strip().split()[0]) / 1024, 1)
    return out

while time.time() < end_at:
    t = time.time()
    cmd = ['docker', 'stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'] + names
    res = subprocess.run(cmd, capture_output=True, text=True)
    containers = {}
    for line in res.stdout.strip().splitlines():
        parts = line.split('\t')
        if len(parts) < 3:
            continue
        cname = parts[0]
        cpu = float(parts[1].replace('%', '').strip() or 0)
        mem_used = parts[2].split('/')[0].strip()
        containers[cname] = {'cpuPct': cpu, 'memMiB': parse_mem_mib(mem_used)}
    samples.append({'ts': round(t, 3), 'hostMem': host_mem(), 'containers': containers})
    sleep_left = 1.0 - (time.time() - t)
    if sleep_left > 0 and time.time() < end_at:
        time.sleep(sleep_left)

print(json.dumps({'duration': duration, 'count': len(samples), 'samples': samples}))
PY
    ;;

  *)
    echo "Usage: $0 {mem|build|images|start|stop|cleanup|sample}" >&2
    exit 1
    ;;
esac
