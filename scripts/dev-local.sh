#!/bin/sh
# 本地 npm 项目（Next.js + Temporal Worker）的启停脚本。
# 只管理本机 node 进程，不涉及 Docker 中间件（MySQL / Redis / Temporal 请单独运维）。
#
#   npm run dev:local:start     后台启动，等待端口就绪
#   npm run dev:local:stop      停止
#   npm run dev:local:restart   重启
#   npm run dev:local:status    查看状态
#   npm run dev:local:logs      跟随日志
set -eu

cd "$(dirname "$0")/.."

STATE_DIR="$PWD/.runtime/dev-local"
LOG_DIR="$PWD/logs/dev-local"
NEXT_PID_FILE="$STATE_DIR/next.pid"
WORKER_PID_FILE="$STATE_DIR/worker.pid"
PORT="${DEV_LOCAL_PORT:-3001}"
BASE_URL="http://127.0.0.1:$PORT"
READY_TIMEOUT="${DEV_LOCAL_READY_TIMEOUT:-120}"

mkdir -p "$STATE_DIR" "$LOG_DIR"

is_running() {
  [ -f "$1" ] || return 1
  pid=$(cat "$1" 2>/dev/null || true)
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

kill_tree() {
  for child in $(pgrep -P "$1" 2>/dev/null || true); do
    kill_tree "$child"
  done
  kill -TERM "$1" 2>/dev/null || true
}

stop_one() {
  pid_file=$1
  name=$2
  if is_running "$pid_file"; then
    pid=$(cat "$pid_file")
    echo "停止 $name (pid $pid)"
    kill_tree "$pid"
    attempt=0
    while is_running "$pid_file" && [ "$attempt" -lt 50 ]; do
      sleep 0.2
      attempt=$((attempt + 1))
    done
    if is_running "$pid_file"; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$pid_file"
}

stop_all() {
  stop_one "$NEXT_PID_FILE" "Next.js"
  stop_one "$WORKER_PID_FILE" "Temporal Worker"
  # 兜底：清掉 pidfile 丢失后残留的进程（方括号避免匹配到本脚本自身）。
  pkill -f "[n]ext dev --turbopack" 2>/dev/null || true
  pkill -f "[s]rc/lib/temporal/worker.ts" 2>/dev/null || true
}

start_next() {
  if is_running "$NEXT_PID_FILE"; then
    echo "Next.js 已在运行 (pid $(cat "$NEXT_PID_FILE"))"
    return 0
  fi
  echo "启动 Next.js :${PORT}（日志 logs/dev-local/next.log）"
  PORT="$PORT" nohup npm run dev:next > "$LOG_DIR/next.log" 2>&1 &
  echo $! > "$NEXT_PID_FILE"
}

start_worker() {
  if is_running "$WORKER_PID_FILE"; then
    echo "Temporal Worker 已在运行 (pid $(cat "$WORKER_PID_FILE"))"
    return 0
  fi
  echo "启动 Temporal Worker（日志 logs/dev-local/worker.log）"
  nohup npm run dev:temporal-worker > "$LOG_DIR/worker.log" 2>&1 &
  echo $! > "$WORKER_PID_FILE"
}

wait_ready() {
  attempt=1
  while [ "$attempt" -le "$READY_TIMEOUT" ]; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$BASE_URL/zh" || true)
    if [ "$code" = "200" ]; then
      return 0
    fi
    if ! is_running "$NEXT_PID_FILE"; then
      echo "Next.js 进程已退出，请看 logs/dev-local/next.log" >&2
      return 1
    fi
    sleep 1
    attempt=$((attempt + 1))
  done
  echo "等待 $BASE_URL 就绪超时（${READY_TIMEOUT}s），请看 logs/dev-local/next.log" >&2
  return 1
}

worker_ready() {
  if is_running "$WORKER_PID_FILE" && grep -q '"state":"RUNNING"\|state: .RUNNING.' "$LOG_DIR/worker.log" 2>/dev/null; then
    echo "Worker: RUNNING"
  elif is_running "$WORKER_PID_FILE"; then
    echo "Worker: starting (pid $(cat "$WORKER_PID_FILE"))"
  else
    echo "Worker: stopped"
  fi
}

case "${1:-}" in
  start)
    start_next
    start_worker
    wait_ready
    echo "就绪: $BASE_URL"
    worker_ready
    ;;
  stop)
    stop_all
    echo "已停止 npm 本地项目（中间件容器未受影响）"
    ;;
  restart)
    stop_all
    start_next
    start_worker
    wait_ready
    echo "已重启: $BASE_URL"
    worker_ready
    ;;
  status)
    if is_running "$NEXT_PID_FILE"; then
      echo "Next.js: running (pid $(cat "$NEXT_PID_FILE")) -> $(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$BASE_URL/zh" || echo 'no-response') $BASE_URL"
    else
      echo "Next.js: stopped"
    fi
    worker_ready
    ;;
  logs)
    tail -n 50 -f "$LOG_DIR/next.log" "$LOG_DIR/worker.log"
    ;;
  *)
    echo "用法: $0 {start|stop|restart|status|logs}" >&2
    exit 2
    ;;
esac
