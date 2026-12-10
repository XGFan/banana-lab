#!/usr/bin/env bash
# Local dev runner: starts the Go backend and the Vite dev server in the
# foreground with prefixed, interleaved logs. Vite already reloads on FS
# changes; the backend does not — restart this script after Go edits.
#
# Env overrides:
#   BACKEND_PORT   default 8000  (must match config.yaml server_port unless overridden)
#   FRONTEND_PORT  default 5173  (Vite)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${ROOT_DIR}"

BACKEND_PORT="${BACKEND_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-5173}"

if [[ ! -f "${ROOT_DIR}/config.yaml" ]]; then
  echo "[dev] config.yaml not found at repo root — backend won't boot." >&2
  exit 1
fi

kill_port() {
  local port="$1"
  local pids
  pids="$(lsof -ti tcp:"${port}" 2>/dev/null || true)"
  if [[ -n "${pids}" ]]; then
    echo "[dev] freeing port ${port} (pids: ${pids})"
    kill ${pids} 2>/dev/null || true
    sleep 0.3
  fi
}

kill_port "${BACKEND_PORT}"
kill_port "${FRONTEND_PORT}"

prefix() {
  local tag="$1"
  local color="$2"
  awk -v tag="${tag}" -v color="${color}" '{printf "\033[%sm[%s]\033[0m %s\n", color, tag, $0; fflush()}'
}

cleanup() {
  echo
  echo "[dev] stopping..."
  if [[ -n "${BACKEND_PID:-}" ]]; then kill "${BACKEND_PID}" 2>/dev/null || true; fi
  if [[ -n "${FRONTEND_PID:-}" ]]; then kill "${FRONTEND_PID}" 2>/dev/null || true; fi
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "[dev] building web/dist (so the Go binary's embedded SPA fallback is up to date)"
npm run build --prefix web 2>&1 | prefix "build   " "33"
build_status="${PIPESTATUS[0]}"
if [[ "${build_status}" -ne 0 ]]; then
  echo "[dev] frontend build failed (exit ${build_status}); aborting." >&2
  exit "${build_status}"
fi

echo "[dev] backend  → http://127.0.0.1:${BACKEND_PORT}"
echo "[dev] frontend → http://127.0.0.1:${FRONTEND_PORT}  (Vite HMR enabled)"
echo

SERVER_PORT="${BACKEND_PORT}" go run ./cmd/server 2>&1 | prefix "backend " "36" &
BACKEND_PID=$!

VITE_BACKEND_ORIGIN="http://127.0.0.1:${BACKEND_PORT}" \
  npm run dev --prefix web -- --host 127.0.0.1 --port "${FRONTEND_PORT}" 2>&1 | prefix "frontend" "35" &
FRONTEND_PID=$!

wait
