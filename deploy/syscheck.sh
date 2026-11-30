#!/usr/bin/env bash
# Daily (lobby-syscheck.timer): disk and memory. Reports a failure to Healthchecks.io when the
# disk is over 80% full or less than 10% of memory is available; otherwise a success.
set -Eeuo pipefail
CONFIG="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"
set -a
# shellcheck source=/dev/null
. "$CONFIG/ops.env"
set +a

disk="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')"
mem_total="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
mem_avail="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
mem_used=$((100 - mem_avail * 100 / mem_total))
backups="$(du -sh /var/backups/lobby-bot 2>/dev/null | cut -f1 || echo '?')"
report="disk ${disk}% used, memory ${mem_used}% used, local backups ${backups}"
echo "$report"

problem=""
((disk > 80)) && problem="disk over 80%"
((mem_avail * 100 / mem_total < 10)) && problem="${problem:+$problem, }less than 10% memory available"

[[ -n "${HC_PING_SYSTEM:-}" ]] || exit 0
if [[ -n "$problem" ]]; then
  curl -fsS -m 10 --retry 3 --data-raw "$problem: $report" "$HC_PING_SYSTEM/fail" >/dev/null
else
  curl -fsS -m 10 --retry 3 --data-raw "$report" "$HC_PING_SYSTEM" >/dev/null
fi
