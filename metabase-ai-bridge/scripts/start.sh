#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi
export MB_URL="${MB_URL:-http://127.0.0.1:3000}"
export BRIDGE_PORT="${BRIDGE_PORT:-3100}"
export PROXY_PORT="${PROXY_PORT:-3001}"
export BRIDGE_ALLOW_MOCK="${BRIDGE_ALLOW_MOCK:-0}"
exec npm run dev
