#!/usr/bin/env bash
# Every 5 minutes (lobby-healthping.timer): pings Healthchecks.io when the bot reports healthy,
# and reports a failure otherwise. No ping for 10 minutes means an alert email.
set -Eeuo pipefail
CONFIG="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"
set -a
# shellcheck source=/dev/null
. "$CONFIG/ops.env"
set +a
[[ -n "${HC_PING_HEALTH:-}" ]] || exit 0

id="$(docker ps -q --filter label=com.docker.compose.project=lobby --filter label=com.docker.compose.service=app | head -n 1)"
status="not running"
[[ -n "$id" ]] && status="$(docker inspect -f '{{.State.Health.Status}}' "$id")"

if [[ "$status" == healthy ]]; then
  curl -fsS -m 10 --retry 3 "$HC_PING_HEALTH" >/dev/null
else
  detail=""
  [[ -n "$id" ]] && detail="$(docker exec "$id" wget -qO- http://127.0.0.1:8080/healthz 2>&1 || true)"
  curl -fsS -m 10 --retry 3 --data-raw "bot is $status on $(hostname): $detail" "$HC_PING_HEALTH/fail" >/dev/null
fi
echo "bot: $status"
